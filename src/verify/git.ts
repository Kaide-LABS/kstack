// Implements PHASE_1_SPEC.md §6.5 -- [DET]
//
// Thin, typed wrappers over the exact git plumbing commands the deterministic verifiers need. No
// function in this module parses porcelain output; all use plumbing or explicitly stable formats
// (`-z`, `--format=%B`), because porcelain output is documented by git as subject to change.

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { ContinuityError, ForeignCommitsError, InternalError, NotResetError, UsageError } from "../domain/errors.ts";
import { approvalGiven, commitsAreWhole, currentRunCancelled, outsideCancelScope, repositorySwitches, runProcess } from "../util/exec.ts";
import { BUILD_MARK } from "../util/git-switches.ts";
import { mapOrdered } from "../util/ordered-map.ts";
import { OSA_DIR_NAME } from "../util/paths.ts";
import { isRefusal } from "../util/program-path.ts";
import { shellWord } from "../util/shell-word.ts";
import { keepBeforeReset, type Kept } from "./kept.ts";
import { readOwnCommits, recordOwnCommit } from "./own-commits.ts";

const GIT_TIMEOUT_MS = 30_000;

/** How many independent read-only git calls of one list run at once (see `mapOrdered`). */
const READS_IN_PARALLEL = 6;

async function git(repoDir: string, args: readonly string[], extra: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: string } = {}) {
  return runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS, ...extra });
}

/**
 * A copy of git's index to work in. git takes a file for unchanged when size and times are as the index notes them, unless the file is not older than the
 * index itself; a copy is newer than the original, so an edit of the same size saved in the second in which git wrote the index would pass as unchanged.
 * The copy is therefore dated to the first second of 1970: git then compares the content of every file.
 */
export async function copyIndex(repoDir: string, to: string): Promise<void> {
  await copyFile(await gitPathOf(repoDir, "index"), to);
  await utimes(to, 1, 1);
}

/** The folder of the repository's main checkout, from any of its worktrees. */
export async function mainFolder(repoDir: string): Promise<string> {
  const r = await git(repoDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return r.exitCode === 0 ? resolve(r.stdout.trim(), "..") : repoDir;
}

/** `git --version`'s raw stdout, trimmed, or `null` if git is not found or fails to run. */
export async function gitVersion(repoDir: string): Promise<string | null> {
  const result = await git(repoDir, ["--version"]);
  if (result.exitCode !== 0) {
    return null;
  }
  return result.stdout.trim();
}

/** Why KStack did not start the git it found (it lies in the project), or null. */
export async function gitRefusal(repoDir: string): Promise<string | null> {
  const { exitCode, stderr } = await git(repoDir, ["--version"]);
  return exitCode === null && isRefusal(stderr) ? stderr : null;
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
  const result = await git(repoDir, ["rev-parse", "--show-prefix"]);
  // Never guessed: taken for the whole repository by mistake, a project would have the folders beside it committed and reset.
  if (result.exitCode !== 0) throw new InternalError(`git rev-parse --show-prefix failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, stderr: result.stderr });
  return result.stdout.replace(/\/?\r?\n?$/, "");
}

/**
 * The top of the repository `repoDir` lies in: only that can be cloned. Git says where it is, because `repoDir` may be a link, and `..` from it leads
 * elsewhere. For reading only: outside a repository it is `repoDir`, and the clone says what is wrong.
 */
export async function repositoryTop(repoDir: string): Promise<string> {
  if (existsSync(join(repoDir, ".git"))) return repoDir;
  const top = await git(repoDir, ["rev-parse", "--show-toplevel"]);
  return top.exitCode === 0 ? resolve(top.stdout.replace(/\r?\n$/, "")) : repoDir;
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
 * Builds the pathspec list every working-tree primitive below passes after `--`: `.`, the project's folder (git runs in it), and one exclusion per
 * caller-supplied path in it. At the top of a repository that is the whole repository. In a subfolder of a larger one it is that subfolder only: what
 * lies beside it belongs to the person, and no primitive here may look at it, commit it or put it back.
 *
 * The positive element is mandatory. An `:(exclude)` pathspec only ever *subtracts* from the set some positive pathspec already selected, so an
 * exclude-only list matches nothing at all.
 */
function treePathspecs(excludeDirs: readonly string[]): readonly string[] {
  return [PROJECT_FOLDER, ...excludeDirs.flatMap((d) => [`:(exclude)${d}`, ...(d === OSA_DIR_NAME ? [`:(exclude,glob)${OSA_BELOW}`] : [])])];
}

/** `.osa/` in any folder: a folder of the project may be a project of its own, with KStack's notes in it. */
const OSA_BELOW = `**/${OSA_DIR_NAME}/**`;

const PROJECT_FOLDER = ".";
/** Everything of the repository that lies outside the project's folder. Only where that is a subfolder: at the top git would refuse it as empty. */
const OUTSIDE_PROJECT: readonly string[] = [":(top)", ":(exclude)."];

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
 * Only `repoDir` itself is looked at, see {@link treePathspecs}. `excludeDirs` holds directories in it to leave out of all three probes.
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
 * Keeps `git add -A` from even opening the files under `.osa/`, in any folder. They are rewritten and renamed while OSA runs (the live turn record is written in the
 * background), and an `add` that reads one mid-write fails as a whole ("short read while indexing", "unable to stat"). Unstaging them afterwards is
 * too late for that. The `[a]` is on purpose: a plain `:(exclude).osa` names the directory, which makes `git add` exit 1 when the repository
 * ignores it; a wildcard names nothing.
 */
const SKIP_OSA_PATHSPECS: readonly string[] = [":(exclude,glob)**/.os[a]/**"];

/** The directories of the project to unstage. */
const unstagePathspecs = (dirs: readonly string[]): readonly string[] => dirs.flatMap((d) => [`:(literal)${d}`, ...(d === OSA_DIR_NAME ? [`:(glob)${OSA_BELOW}`] : [])]);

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
 *
 * In a subfolder of a larger repository the commit names the project's folder (`git commit -- <paths>`), so what the person has staged elsewhere is
 * neither committed nor unstaged.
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
  const added = await git(repoDir, ["add", "-A", "--", PROJECT_FOLDER, ...SKIP_OSA_PATHSPECS]);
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

  const only = (await projectPrefix(repoDir)) === "" ? [] : ["--", ...treePathspecs(excluded)];
  const committed = await git(repoDir, ["commit", "--quiet", "-m", message, ...only]);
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
 * {@link stageAllAndCommit} for what {@link workingTreeChanges} found, or null when there turns out to be nothing to commit: a commit hook that formats a
 * file and stages it can leave the index different from HEAD while the files are not, and `git add` then puts the index right.
 */
export async function commitLeftovers(repoDir: string, message: string, excludeDirs: readonly string[]): Promise<string | null> {
  try {
    return await stageAllAndCommit(repoDir, message, excludeDirs);
  } catch (err) {
    if ((await workingTreeChanges(repoDir, excludeDirs)).hasAny) throw err;
    return null;
  }
}

/**
 * [DET] Records an EMPTY commit (`git commit --allow-empty`) and returns the new HEAD. Used only as an explicit "audit pass" marker for a turn that
 * found nothing left to change (see `runTurn`); it never stages or alters any file. In a subfolder `--only` (without paths) keeps what the person has
 * staged elsewhere out of it. Throws {@link InternalError} if git refuses.
 */
export async function commitEmpty(repoDir: string, message: string): Promise<string> {
  const only = (await projectPrefix(repoDir)) === "" ? [] : ["--only"];
  const committed = await wholeWhenAsked(() => git(repoDir, ["commit", "--quiet", "--allow-empty", ...only, "-m", message]));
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
 * In a subfolder of a larger repository only the project's folder is put back, in the index and on disk. HEAD moves as above, but a file outside the
 * folder keeps its content and its place in the index, also when a discarded commit had changed it.
 *
 * Before that, what is about to be taken away is kept ({@link keepBeforeReset}); the return value says where, or null when there was nothing. With `own`
 * the folder is one of KStack's own part folders, where nobody else works: it is put back as it is, without the check and without keeping. `also` are
 * files the caller writes over afterwards. A submodule is left as it is, whatever `submodule.recurse` says.
 *
 * A non-zero exit throws {@link InternalError}, exactly as {@link revParse} does. Every realistic
 * cause (a bad object, an unwritable index, a locked file) is a genuinely unexpected operator- or
 * environment-level condition, not a modelled outcome this wrapper should report by returning.
 */
export async function resetHard(repoDir: string, rev: string, options: { readonly own?: boolean; readonly also?: readonly string[]; readonly lineDir?: string; readonly branch?: string | null } = {}): Promise<Kept | null> {
  const own = options.own === true;
  if (options.branch !== undefined) await refuseOnOtherBranch(repoDir, options.branch);
  if (!own) await refuseOverForeignCommits(repoDir, rev);
  const target = await revParse(repoDir, rev);
  const kept = own ? null : await keepBeforeReset(repoDir, target, options.also, options.lineDir);
  if ((await projectPrefix(repoDir)) !== "") {
    await softReset(repoDir, target);
    const restore = async (paths: readonly string[]): Promise<void> => {
      const restored = await git(repoDir, ["restore", `--source=${target}`, "--staged", "--worktree", "--no-recurse-submodules", "--", ...paths]);
      if (restored.exitCode !== 0) throw new InternalError(`git restore --source=${target} failed in ${repoDir}: ${restored.stderr.trim()}`, { repoDir, rev, stderr: restored.stderr });
    };
    // The attribute files first, as `git reset --hard` does: they say with which line ends the others are written.
    const attributes = await git(repoDir, ["diff", "--name-only", "--no-renames", "--relative", "-z", target, "--", ":(glob)**/.gitattributes"]);
    const first = attributes.stdout.split("\0").filter((p) => p !== "");
    if (first.length > 0) await restore(first.map((p) => `:(literal)${p}`));
    await restore([PROJECT_FOLDER]);
    return kept;
  }
  const result = await git(repoDir, ["reset", "--hard", "--quiet", "--no-recurse-submodules", target]);
  if (result.exitCode !== 0) {
    throw new InternalError(`git reset --hard ${rev} failed in ${repoDir}: ${result.stderr.trim()}`, {
      repoDir,
      rev,
      exitCode: result.exitCode,
      stderr: result.stderr,
    });
  }
  return kept;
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
export async function resetSoft(repoDir: string, rev: string, options: { readonly branch?: string | null } = {}): Promise<void> {
  if (options.branch !== undefined) await refuseOnOtherBranch(repoDir, options.branch);
  await refuseOverForeignCommits(repoDir, rev);
  await softReset(repoDir, rev);
}

async function softReset(repoDir: string, rev: string): Promise<void> {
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

/**
 * The commits after `rev` that KStack cannot show to be its own or an AI tool's, oldest first. Git's log of the branch tells them apart ({@link BUILD_MARK}); the
 * notes KStack commits before the approval are in a list of their own. A tool that hides KStack's variables from git looks like a person here.
 */
export async function foreignCommits(repoDir: string, rev: string): Promise<readonly string[]> {
  const commits = await commitsBetween(repoDir, rev, "HEAD");
  if (commits.length === 0) return [];
  const log = await git(repoDir, ["log", "--walk-reflogs", "--format=%H%x00%gs%x00%s", "HEAD"]);
  const made = new Set(log.stdout.split("\n").map((l) => l.split("\0")).filter(([, entry = "", subject = ""]) => madeUnderMark(entry, subject)).map(([oid]) => oid));
  const own = await readOwnCommits(repoDir);
  return commits.filter((c) => !made.has(c) && !own.has(c));
}

/**
 * Whether this entry of git's log says that the commit was made under the mark, not only moved to: a checkout, a reset or a fast-forward carries the mark
 * too and may lead to a person's commit. The entry of a new commit goes on with its subject, that of a merge says so.
 */
function madeUnderMark(entry: string, subject: string): boolean {
  if (!entry.startsWith(BUILD_MARK.GIT_REFLOG_ACTION)) return false;
  const flat = (text: string): string => text.replace(/\s+/g, " ").trim();
  const said = /^(?: \([a-z ]+\))?: (.+)$/.exec(entry.slice(BUILD_MARK.GIT_REFLOG_ACTION.length))?.[1];
  return said !== undefined && (flat(subject).startsWith(flat(said)) || said.startsWith("Merge made by "));
}

/** The branch HEAD is on, or null when it is on none. */
export async function branchOn(repoDir: string): Promise<string | null> {
  const r = await git(repoDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return r.exitCode === 0 ? r.stdout.trim() : null;
}

/** A reset moves the branch HEAD is on, so it is made only on the one the build runs on: the person may have switched while an AI tool worked. */
async function refuseOnOtherBranch(repoDir: string, expected: string | null): Promise<void> {
  const now = await branchOn(repoDir);
  if (now === expected) return;
  const git = `git -C ${shellWord(repoDir)}`;
  throw new NotResetError(
    `The last AI tool's work has to be done again, but the project is on ${now === null ? "no branch" : `branch ${now}`} now, not on ${expected === null ? "the commit (no branch)" : `${expected},`} where the build runs. ` +
      `KStack moves nothing that you switched to, so it stopped before the reset. ${expected === null ? "Check out where the build ran" : `Go back with \`${git} switch ${shellWord(expected)}\``}, then carry the build on.` +
      (now === null ? "" : ` If the AI tool committed after the switch, those commits are on ${now}: look with \`${git} log ${shellWord(now)}\`.`),
    { repoDir },
  );
}

/** No reset takes a commit off the branch that KStack did not make: it may be a person's, made while an AI tool worked. */
async function refuseOverForeignCommits(repoDir: string, rev: string): Promise<void> {
  const foreign = await foreignCommits(repoDir, rev);
  if (foreign.length === 0) return;
  const shown = (await commitSummaries(repoDir, foreign.slice(0, 5))).map((c) => `${c.id} ${c.subject}`).join("; ");
  throw new ForeignCommitsError(
    `The last AI tool's work has to be done again, but meanwhile commits that KStack did not make came onto the branch: ${shown}${foreign.length > 5 ? ` and ${String(foreign.length - 5)} more` : ""}. ` +
      "KStack takes no such commit off the branch, so it stopped, and nothing was changed. " +
      "Some AI tools hide KStack's mark from git: if these commits are the AI tool's own, nothing is wrong, and the build goes on from them when you carry it on.",
    { repoDir, rev, commits: foreign },
  );
}

/** One path that differs between HEAD and the working tree, as {@link uncommittedPaths} reports it. */
export interface UncommittedPath {
  /** POSIX path, counted from the project's folder. */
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
 * [DET] Every path of the project's folder outside `excludeDirs` whose working-tree state differs from HEAD -- edited or staged tracked files, deleted tracked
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
      await copyIndex(repoDir, indexFile);
    } catch {
      await step(["read-tree", base]);
    }
    await step(["add", "-A", "--", PROJECT_FOLDER, ...(excludeDirs.includes(OSA_DIR_NAME) ? SKIP_OSA_PATHSPECS : [])]);
    if (excludeDirs.length > 0) {
      await step(["reset", "--quiet", "--", ...unstagePathspecs(excludeDirs)]);
    }
    // `--raw -z`: ":<old mode> <new mode> <old oid> <new oid> <status>\0<path>\0" per path.
    const fields = (await step(["diff-index", "--cached", "--raw", "--no-renames", "--relative", "-z", base])).split("\0");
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

/** True for `.osa` in any folder and anything under it: OSA's own local files, which no OSA commit step may ever stage. */
export function isOsaPath(path: string): boolean {
  return path.split(/[\\/]/).includes(OSA_DIR_NAME);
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
    throw new InternalError(`refusing to commit "${osaPath}": files under ${OSA_DIR_NAME}/ are KStack's own and are never committed`, { repoDir, path: osaPath });
  }
  return wholeWhenAsked(() => addAndCommit(repoDir, message, paths));
}

/**
 * Before the approval a filter that only the repository defines is switched off (src/util/git-switches.ts). A file it should change, for example encrypt,
 * must not be committed without it, so such a commit is refused.
 */
async function refuseUnfiltered(repoDir: string, paths: readonly string[]): Promise<void> {
  const switches = approvalGiven() ? null : await repositorySwitches(repoDir);
  if (switches === null || typeof switches === "string" || switches.filtersOff.length === 0) return;
  const files = await git(repoDir, ["ls-files", "-z", "--cached", "--others", "--", ...paths]);
  const attributes = await git(repoDir, ["check-attr", "-z", "--stdin", "filter"], { stdin: files.stdout });
  const fields = attributes.stdout.split("\0");
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const name = fields[i + 2] ?? "";
    if (!switches.filtersOff.includes(name)) continue;
    throw new UsageError(
      `KStack did not commit ${fields[i] ?? ""}: this repository sends it through the filter "${name}", a program named in the repository's own Git settings. ` +
        `KStack starts no such program before you approve the build. If you trust it, name it in your own Git settings too: git config --global filter.${name}.clean "...".`,
      { repoDir, filter: name },
    );
  }
}

async function addAndCommit(repoDir: string, message: string, paths: readonly string[]): Promise<string> {
  await refuseUnfiltered(repoDir, paths);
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
  // The path is printed relative to the working directory git ran in unless it is already absolute: the real folder, when repoDir is a link.
  return resolve(realpathSync.native(repoDir), result.stdout.trim());
}

/** {@link gitPathOf} for several names in ONE git call (`rev-parse` accepts repeated `--git-path`), in the order of `names`. */
export async function gitPathsOf(repoDir: string, names: readonly string[]): Promise<readonly string[]> {
  const result = await gitReadOnly(repoDir, ["rev-parse", ...names.flatMap((name) => ["--git-path", name])]);
  const lines = result.stdout.split(/\r?\n/).filter((line) => line !== "");
  if (result.exitCode !== 0 || lines.length !== names.length) {
    throw new InternalError(`git rev-parse --git-path ${names.join(" --git-path ")} failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, names, exitCode: result.exitCode, stderr: result.stderr });
  }
  return lines.map((line) => resolve(realpathSync.native(repoDir), line.trim()));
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
 * A sha256 over the uncommitted state of the project's folder outside `excludeDirs`: `git diff --no-ext-diff --binary HEAD -- . :(exclude)<dir>...`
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

/** An index of its own for git calls in a larger repository, see {@link projectIndex}. */
export interface ProjectIndex {
  /** The environment that makes git use it. */
  readonly env: Readonly<Record<string, string>>;
  /** Copies what it holds staged for the project's folder into the real index. */
  adopt(): Promise<void>;
  remove(): Promise<void>;
}

/**
 * A temporary copy of the index in which everything outside the project's folder is as in HEAD, for the steps that take the whole index and cannot be
 * told to look at one folder only: a merge, its abort and its commit. What the person has staged elsewhere would stop the merge, or be committed with
 * it, or be lost in the abort; so git never sees it, and the real index keeps it. Null when the project is the whole repository.
 */
export async function projectIndex(repoDir: string): Promise<ProjectIndex | null> {
  if ((await projectPrefix(repoDir)) === "") return null;
  const scratch = await mkdtemp(join(tmpdir(), "osa-index-"));
  const env = { ...inheritedEnv(), GIT_INDEX_FILE: join(scratch, "index") };
  const step = async (args: readonly string[], extra: { readonly env?: Readonly<Record<string, string>>; readonly stdin?: string }): Promise<string> => {
    const result = await git(repoDir, args, extra);
    if (result.exitCode !== 0) throw new InternalError(`git ${args.join(" ")} failed in ${repoDir}: ${result.stderr.trim()}`, { repoDir, stderr: result.stderr });
    return result.stdout;
  };
  const remove = (): Promise<void> => rm(scratch, { recursive: true, force: true });
  try {
    await copyIndex(repoDir, env.GIT_INDEX_FILE);
    await step(["reset", "--quiet", "--", ...OUTSIDE_PROJECT], { env });
  } catch (err) {
    await remove();
    throw err;
  }
  return {
    env,
    remove,
    adopt: async () => {
      // ":<old mode> <new mode> <old oid> <new oid> <status>\0<path>\0" becomes "<new mode> <new oid> 0\t<path>\0"; mode 0 takes a path out.
      const staged = await step(["diff-index", "--cached", "--raw", "--no-renames", "-z", "HEAD"], { env });
      const entries = staged.replace(/:\d+ (\d+) [0-9a-f]+ ([0-9a-f]+) [A-Z]\d*\0([^\0]+)\0/g, "$1 $2 0\t$3\0");
      if (entries !== "") await step(["update-index", "-z", "--index-info"], { stdin: entries });
    },
  };
}

/** What {@link outsideChanges} compares: per path, counted from the project's folder, how the file looks; and HEAD. */
export interface OutsideState {
  readonly head: string;
  readonly files: ReadonlyMap<string, string>;
}

/**
 * The changed, staged and new files outside the project's folder (ignored ones are not listed), or null when the project is the whole repository. They are the
 * person's: KStack only reads their names, so it can say when a turn changed one.
 */
export async function outsideState(repoDir: string): Promise<OutsideState | null> {
  if ((await projectPrefix(repoDir)) === "") return null;
  const listed = await gitReadOnly(repoDir, ["ls-files", "--modified", "--others", "--exclude-standard", "-z", "--", ...OUTSIDE_PROJECT, `:(exclude,top,glob)${OSA_BELOW}`]);
  if (listed.exitCode !== 0) throw new InternalError(`git ls-files failed in ${repoDir}: ${listed.stderr.trim()}`, { repoDir, stderr: listed.stderr });
  const staged = await gitReadOnly(repoDir, ["diff", "--cached", "--raw", "--no-renames", "--abbrev=40", "-z", "HEAD", "--", ...OUTSIDE_PROJECT]);
  if (staged.exitCode !== 0) throw new InternalError(`git diff --cached failed in ${repoDir}: ${staged.stderr.trim()}`, { repoDir, stderr: staged.stderr });
  const nameOf = await projectNames(repoDir);
  const inIndex = new Map([...staged.stdout.matchAll(/(:[^\0]*)\0([^\0]+)\0/g)].map((m) => [nameOf(m[2] ?? ""), m[1] ?? ""]));
  const names = [...new Set([...listed.stdout.split("\0").filter((p) => p !== ""), ...inIndex.keys()])];
  const looks = await mapOrdered(names, READS_IN_PARALLEL, async (p): Promise<[string, string]> => {
    const s = await stat(join(repoDir, p)).catch(() => null);
    return [p, `${s === null ? "gone" : `${String(s.size)} ${String(s.mtimeMs)}`} ${inIndex.get(p) ?? ""}`];
  });
  return { head: await revParse(repoDir, "HEAD"), files: new Map(looks) };
}

/** The files outside the project's folder that differ since `before`: changed, new, gone or put back on disk, and those that commits made since then hold. Sorted. */
export async function outsideChanges(repoDir: string, before: OutsideState | null): Promise<{ readonly files: readonly string[]; readonly committed: readonly string[] }> {
  const now = before === null ? null : await outsideState(repoDir);
  if (before === null || now === null) return { files: [], committed: [] };
  const committed = now.head === before.head ? [] : (await changedPathsNoRenames(repoDir, before.head, now.head)).filter((p) => p.startsWith("../")).sort();
  const files = [...new Set([...before.files.keys(), ...now.files.keys()])].filter((p) => before.files.get(p) !== now.files.get(p) && !committed.includes(p)).sort();
  return { files, committed };
}

/** Every file of the project as HEAD holds it: its path from the project's folder, and its mode and content id. */
export async function committedFiles(repoDir: string): Promise<{ readonly path: string; readonly id: string }[]> {
  const listed = await gitReadOnly(repoDir, ["ls-tree", "-r", "-z", "HEAD", "--", "."]);
  if (listed.exitCode !== 0) throw new InternalError(`git ls-tree failed in ${repoDir}: ${listed.stderr.trim()}`, { repoDir, stderr: listed.stderr });
  return listed.stdout.split("\0").filter((l) => l !== "").map((l) => ({ id: l.slice(0, l.indexOf("\t")), path: l.slice(l.indexOf("\t") + 1) }));
}
