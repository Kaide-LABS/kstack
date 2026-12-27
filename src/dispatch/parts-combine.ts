// Checks the parts of a phase and merges them into the main repository, uncommitted (SW5 build plan, step 5).
//
// Before anything is merged, the main repository must be clean and on the base commit, and each part must be on its own branch, with that
// branch still containing the base. Each part's actual changes (`git diff --raw --no-renames` against the base, so a rename shows its old and
// new paths) must lie inside its declared files, the declared sets must not overlap (part-split.ts rules), no declared path may be a symlink or
// junction (checked on disk, never followed, and no committed symlink under a declared folder), and no part may leave uncommitted or untracked
// work outside `.osa/` (OSA's own bookkeeping), since that work would not be merged. Any problem stops the combine with a result, never a throw.
//
// Then one `git merge --no-ff --no-commit` names every part's branch in declared order. Git refuses a second merge while one is pending, so the
// parts cannot be merged one by one. Git's own merge is never interrupted by the run's cancel (a git process killed mid-merge can leave
// index.lock behind), so the cancel is honoured right after it. The staged files must then be exactly the union of the parts' changes. On any
// failure the merge is aborted and reported, and every part's worktree and branch are kept. Nothing is committed and nothing is rebuilt.

import { existsSync, type Stats } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { RunCancelledError } from "../domain/errors.ts";
import { currentRunCancelled, outsideCancelScope, runCancelScope, runProcess } from "../util/exec.ts";
import { OSA_DIR_NAME } from "../util/paths.ts";
import { outsideState, projectIndex, projectNames, workingTreeChanges, type ProjectIndex, type WorkingTreeChanges } from "../verify/git.ts";
import { isSharedFile, normaliseDeclaredPath, overlapReason, overlappingPairs } from "./part-split.ts";
import type { PartLetter } from "./parts-index.ts";
import type { WorktreeEntry } from "./worktree-registry.ts";

const GIT_TIMEOUT_MS = 60_000;

/** OSA's own bookkeeping under the repository root: written during every run, so it never counts as work left behind. */
const OSA_EXCLUDES: readonly string[] = [OSA_DIR_NAME];

export interface CombinePart {
  readonly letter: PartLetter;
  /** The part's branch, named in the merge. */
  readonly branch: string;
  /** The part's worktree: its actual changes are read here. */
  readonly worktreePath: string;
  /** The part's declared files, as read from its spec. */
  readonly declaredFiles: readonly string[];
}

export interface CombineInput {
  /** The main repository, where the merge is left in progress. */
  readonly repoDir: string;
  /** The commit every part's worktree starts from. */
  readonly baseSha: string;
  /** The parts in declared order: the merge names them in this order. */
  readonly parts: readonly CombinePart[];
  /** The run's worktree registry entries, when the caller has them. When given, every part needs an entry for its branch, made from baseSha. */
  readonly registry?: readonly WorktreeEntry[];
}

/**
 * Tests only (as in parts-run.ts). `afterChecks` runs once every part has passed, before the merge; `afterMerge` right after git's merge
 * returns; `beforeStagedCheck` after the merge has succeeded, before the staged files are read.
 */
export interface CombineDeps {
  readonly afterChecks?: (repoDir: string) => Promise<void> | void;
  readonly afterMerge?: (repoDir: string) => Promise<void> | void;
  readonly beforeStagedCheck?: (repoDir: string) => Promise<void> | void;
}

export interface CombinePartReport {
  readonly letter: PartLetter;
  readonly branch: string;
  readonly worktreePath: string;
  readonly declaredFiles: readonly string[];
  /** Every repo-relative path the part changed, renames as both old and new path. Empty when it could not be read. */
  readonly changedFiles: readonly string[];
  /** Why this part stopped the combine; null when it passed its checks. */
  readonly problem: string | null;
}

export type CombineResult = { readonly ok: true; readonly mergedFiles: readonly string[] } | { readonly ok: false; readonly reason: string; readonly parts: readonly CombinePartReport[] };

export type MergeResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

async function git(cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>) {
  return runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS, ...(env !== undefined ? { env } : {}) });
}

/** A git call that the run's cancel does not interrupt: used for the merge, the commit of the merge, and everything that follows them. */
export async function gitUninterruptible(cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>) {
  return runCancelScope(new AbortController().signal, () => git(cwd, args, env));
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

function errorLine(err: unknown): string {
  return firstLine(err instanceof Error ? err.message : String(err));
}

/** The kinds of change `workingTreeChanges` found, in words. Only called when something was found. */
function describeChanges(changes: WorkingTreeChanges): string {
  const found: string[] = [];
  if (changes.trackedModified) found.push("modified tracked files");
  if (changes.staged) found.push("staged files");
  if (changes.untracked.length > 0) found.push(`untracked files (${changes.untracked.join(", ")})`);
  return found.join(", ");
}

/** The first problem in the declared file sets: a shared file, then two parts whose sets overlap. Pure. */
function declaredProblem(parts: readonly CombinePart[]): string | null {
  for (const part of parts) {
    const shared = part.declaredFiles.find(isSharedFile);
    if (shared !== undefined) return `Part ${part.letter} declares a shared file (${shared}), so the parts are not combined.`;
  }
  const overlaps = overlappingPairs(parts.map((part) => ({ letter: part.letter, files: part.declaredFiles })));
  return overlaps.length > 0 ? overlapReason(overlaps, "so the parts are not combined") : null;
}

/** True when the changed file is one of the declared files, or sits under a declared folder. Compared case-insensitively, as part-split does. */
function isDeclared(file: string, declared: readonly string[]): boolean {
  const changed = normaliseDeclaredPath(file)?.toLowerCase();
  if (changed === undefined) return false;
  return declared.some((d) => {
    const folder = normaliseDeclaredPath(d)?.toLowerCase();
    return folder !== undefined && (changed === folder || changed.startsWith(`${folder}/`));
  });
}

/** The first symlink or junction on a declared path, walking down from the worktree root. Links are never followed. Null when there is none. */
async function linkProblem(root: string, declared: string): Promise<string | null> {
  const segments = declared.split("/");
  let current = root;
  for (let i = 0; i < segments.length; i++) {
    current = join(current, segments[i] ?? "");
    let info: Stats;
    try {
      info = await lstat(current);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      return `has a declared path ${declared} that could not be checked (${err instanceof Error ? err.message : String(err)})`;
    }
    if (info.isSymbolicLink()) return `has a declared path ${segments.slice(0, i + 1).join("/")} that is a symlink or junction, so it is not followed`;
  }
  return null;
}

interface RawEntry {
  readonly path: string;
  /** The mode after the change: 120000 for a symlink. */
  readonly dstMode: string;
  readonly dstSha: string;
}

/** The entries of `git diff --raw -z`: a metadata field (`:old new oldsha newsha status`), then the path. Pure. */
function parseRaw(text: string): RawEntry[] {
  const fields = text.split("\0");
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i++) {
    const meta = fields[i] ?? "";
    if (!meta.startsWith(":")) continue;
    const path = fields[i + 1] ?? "";
    i++;
    if (path === "") continue;
    const [, dstMode = "", , dstSha = ""] = meta.slice(1).split(" ");
    entries.push({ path, dstMode, dstSha });
  }
  return entries;
}

export async function mergeInProgress(repoDir: string): Promise<boolean> {
  return (await gitUninterruptible(repoDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).exitCode === 0;
}

async function unmergedPaths(repoDir: string, env?: Readonly<Record<string, string>>): Promise<string[]> {
  const result = await gitUninterruptible(repoDir, ["diff", "--name-only", "--diff-filter=U", "-z"], env);
  return result.stdout.split("\0").filter((p) => p !== "").map(await outsideCancelScope(() => projectNames(repoDir)));
}

/** What is still left in the main repository after a merge abort: MERGE_HEAD, an index lock, or changes to tracked files. Untracked files are not counted. */
async function mergeLeftovers(repoDir: string): Promise<string[]> {
  const left: string[] = [];
  if (await mergeInProgress(repoDir)) left.push("MERGE_HEAD is present");
  const lock = await gitUninterruptible(repoDir, ["rev-parse", "--git-path", "index.lock"]);
  if (lock.exitCode === 0 && existsSync(resolve(repoDir, firstLine(lock.stdout)))) left.push("an index lock (index.lock) is present");
  const status = await gitUninterruptible(repoDir, ["status", "--porcelain", "--untracked-files=no", "--", "."]);
  if (status.exitCode !== 0) left.push("a status that could not be read");
  else {
    const lines = status.stdout.split(/\r?\n/).filter((line) => line.length > 0);
    if (lines.length > 0) left.push(`uncommitted changes to ${lines.map((line) => line.slice(3)).join(", ")}`);
  }
  return left;
}

/**
 * Aborts the merge in progress, then says whether the abort worked and what is left. When git refused or restored the merge itself there is no
 * MERGE_HEAD, so nothing is aborted. Never interrupted by the run's cancel. `merging` is the index the merge was made in, when the real one does not
 * hold the merge yet: in a subfolder the abort works on such an index too, or it would drop what the person has staged elsewhere.
 */
export async function abortMerge(repoDir: string, merging: ProjectIndex | null = null): Promise<string> {
  if (!(await mergeInProgress(repoDir))) {
    const left = await mergeLeftovers(repoDir);
    if (left.length > 0) return `No merge was in progress, but the main repository still has: ${left.join("; ")}. Every part is kept.`;
    return "git restored the tree itself: no merge is in progress and nothing is left in the main repository. Every part is kept.";
  }
  const own = merging ?? (await outsideCancelScope(() => projectIndex(repoDir)));
  const abort = await gitUninterruptible(repoDir, ["merge", "--abort"], own?.env);
  if (own !== null && abort.exitCode === 0) await gitUninterruptible(repoDir, ["reset", "--quiet", "--", "."]);
  if (merging === null) await own?.remove();
  const left = await mergeLeftovers(repoDir);
  if (abort.exitCode !== 0) {
    return `The merge abort failed (${firstLine(abort.stderr || abort.stdout)}). Left in the main repository: ${left.length > 0 ? left.join("; ") : "nothing the check could find"}. Every part is kept.`;
  }
  if (left.length > 0) return `The merge was aborted, but the main repository still has: ${left.join("; ")}. Every part is kept.`;
  return "The merge was aborted, the main repository is as it was, and every part is kept.";
}

/**
 * Merges the commits in `refs` (the parts' checked tips) into the main repository, uncommitted, in the order given. The main repository must be
 * at `baseSha` with no modified, staged or untracked work outside `.osa/`; that is checked here, so no caller can merge past it. On a conflict, a
 * failed merge or a cancel the merge is aborted and the reason says so. A merge already in progress is refused and left as it is.
 */
export async function mergeBranches(repoDir: string, baseSha: string, refs: readonly string[], deps: CombineDeps = {}): Promise<MergeResult> {
  if (currentRunCancelled()) return { ok: false, reason: "The run was cancelled before the merge started, so nothing was merged." };
  if (await mergeInProgress(repoDir)) {
    return { ok: false, reason: "A merge is already in progress in the main repository, so nothing was merged; that merge was left as it is." };
  }
  let main: string | null;
  try {
    main = await mainProblem(repoDir, baseSha);
  } catch (err) {
    if (!(err instanceof RunCancelledError)) throw err;
    return { ok: false, reason: "The run was cancelled before the merge started, so nothing was merged." };
  }
  if (main !== null) return { ok: false, reason: `${main} Nothing was merged.` };
  const own = await outsideCancelScope(() => projectIndex(repoDir));
  try {
    return await mergeInto(repoDir, refs, own, deps);
  } finally {
    await own?.remove();
  }
}

async function mergeInto(repoDir: string, refs: readonly string[], own: ProjectIndex | null, deps: CombineDeps): Promise<MergeResult> {
  const merged = await gitUninterruptible(repoDir, ["merge", "--no-ff", "--no-commit", ...refs], own?.env);
  await deps.afterMerge?.(repoDir);
  if (merged.exitCode === 0 && !currentRunCancelled()) {
    try {
      if (own !== null) await outsideCancelScope(() => own.adopt());
    } catch (err) {
      // Another git command holds the real index. The merge is only in the copy so far, so it is taken back there.
      return { ok: false, reason: `the merge could not be taken into the staging area: ${errorLine(err)}. ${await abortMerge(repoDir, own)}` };
    }
    return { ok: true };
  }
  if (merged.exitCode === 0) return { ok: false, reason: `The run was cancelled during the merge. ${await abortMerge(repoDir, own)}` };
  const conflicts = await unmergedPaths(repoDir, own?.env);
  const gitSaid = firstLine(merged.stderr || merged.stdout) || "git printed nothing";
  const cause = conflicts.length > 0 ? `the parts conflict in ${conflicts.join(", ")}` : `git merge failed: ${gitSaid}`;
  const cancelled = currentRunCancelled() ? "The run was cancelled during the merge; " : "";
  return { ok: false, reason: `${cancelled}${cause}. ${await abortMerge(repoDir, own)}` };
}

/** The main repository must hold no modified, staged or untracked work outside `.osa/`, and must be at the base. The first problem, or null. */
async function mainProblem(repoDir: string, baseSha: string): Promise<string | null> {
  let changes: WorkingTreeChanges;
  try {
    changes = await workingTreeChanges(repoDir, OSA_EXCLUDES);
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    return `The main repository's changes could not be read: ${errorLine(err)}.`;
  }
  if (changes.hasAny) return `The main repository has ${describeChanges(changes)} outside ${OSA_DIR_NAME}.`;
  const head = await git(repoDir, ["rev-parse", "HEAD"]);
  if (head.exitCode !== 0) return `The main repository's HEAD could not be read: ${firstLine(head.stderr)}.`;
  const at = head.stdout.trim();
  if (at === baseSha) return null;
  const added = (await git(repoDir, ["merge-base", "--is-ancestor", baseSha, at])).exitCode === 0;
  const help = " Commits were made there while the parts were built. To go on: give them a branch of their own, put this branch back to the base, carry the run on, and merge that branch when the build has finished.";
  return `The main repository is at ${at}, not the base ${baseSha}.${added ? help : ""}`;
}

/**
 * Takes back a merge that KStack began in the main repository and was killed in before it was committed, so that the parts can be merged again. Null when
 * there is nothing to say: no merge was in progress, or it is taken back. Only a merge that is proven to be that one is touched: on the base, of nothing
 * but the parts' tips, with every staged file exactly as a part has it and no file changed since. Then the parts hold all of it, and nothing is lost. A
 * merge that is not proven stays as it is, and the reason is returned.
 */
export async function takeBackCutOffMerge(repoDir: string, baseSha: string, branches: readonly string[]): Promise<string | null> {
  if (currentRunCancelled() || !(await mergeInProgress(repoDir))) return null;
  const left = (why: string): string => `A merge is already in progress in the main repository, and ${why}, so nothing was merged; that merge was left as it is. Finish it or undo it with git merge --abort, then carry the build on.`;
  const read = async (args: readonly string[]): Promise<string | null> => {
    const r = await gitUninterruptible(repoDir, args);
    return r.exitCode === 0 ? r.stdout : null;
  };
  const head = (await read(["rev-parse", "HEAD"]))?.trim();
  if (head !== baseSha) return left("the project is not at the commit the parts were made from");
  const tips: string[] = [];
  for (const branch of branches) {
    const tip = (await read(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]))?.trim();
    if (tip === undefined) return left(`the branch ${branch} could not be read`);
    if (tip !== baseSha) tips.push(tip);
  }
  const file = firstLine((await read(["rev-parse", "--git-path", "MERGE_HEAD"])) ?? "");
  const merging = (await readFile(resolve(repoDir, file), "utf8").catch(() => "")).split(/\r?\n/).filter((l) => l !== "");
  if (merging.length === 0 || [...merging].sort().join() !== [...tips].sort().join()) return left("it is not one of this phase's parts");
  if ((await read(["diff", "--quiet", "--", "."])) === null) return left("files were changed since it began");
  const RAW = ["--raw", "--no-abbrev", "--no-renames", "-z"];
  /** What is there afterwards, by file: its mode and its content's id. */
  const after = (raw: string): string[] => parseRaw(raw).map((e) => `${e.dstMode} ${e.dstSha} ${e.path}`);
  const known = new Set<string>();
  for (const tip of tips) for (const e of after((await read(["diff", ...RAW, baseSha, tip])) ?? "")) known.add(e);
  const staged = await read(["diff", "--cached", ...RAW, "HEAD", "--", "."]);
  if (staged === null || after(staged).some((e) => !known.has(e))) return left("it holds changes that no part made");
  await abortMerge(repoDir);
  return null;
}

/** What the checks learned about one part: the files it changed and the tip they were read from, and why it stopped the combine, if it did. */
interface PartCheck {
  changedFiles: string[];
  tipSha: string | null;
  problem: string | null;
}

/** The first problem with one part, without its name, or null when it passes. Fills in the files it changed and the tip it was read from. */
async function partProblem(input: CombineInput, part: CombinePart, report: PartCheck): Promise<string | null> {
  const head = await git(part.worktreePath, ["rev-parse", "HEAD"]);
  if (head.exitCode !== 0) return `could not read its HEAD: ${firstLine(head.stderr)}`;
  const tip = await git(input.repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${part.branch}`]);
  if (tip.exitCode !== 0) return `could not read its branch ${part.branch}`;
  const tipSha = tip.stdout.trim();
  report.tipSha = tipSha;
  if (head.stdout.trim() !== tipSha) return `is not on its branch ${part.branch}: its worktree is at ${head.stdout.trim()}, but the branch is at ${tipSha}`;
  const ancestor = await git(input.repoDir, ["merge-base", "--is-ancestor", input.baseSha, tipSha]);
  if (ancestor.exitCode === 1) return `does not contain the base ${input.baseSha}, so its branch was rebased or reset`;
  if (ancestor.exitCode !== 0) return `could not check its branch against the base: ${firstLine(ancestor.stderr)}`;
  if (input.registry !== undefined) {
    const entry = input.registry.find((e) => e.branch === part.branch);
    if (entry === undefined) return "has no entry in the worktree registry, so its base cannot be checked";
    if (entry.base_sha !== input.baseSha) return `was made from ${entry.base_sha} according to the worktree registry, not from the base ${input.baseSha}`;
  }
  for (const declaredPath of part.declaredFiles) {
    const link = await linkProblem(part.worktreePath, declaredPath);
    if (link !== null) return link;
  }
  const diff = await git(part.worktreePath, ["diff", "--raw", "--no-renames", "-z", input.baseSha, tipSha]);
  if (diff.exitCode !== 0) return `could not read its changes: ${firstLine(diff.stderr)}`;
  const nameOf = await projectNames(part.worktreePath);
  const entries = parseRaw(diff.stdout).map((e) => ({ ...e, path: nameOf(e.path) }));
  report.changedFiles = [...new Set(entries.map((e) => e.path))].sort();
  const symlink = entries.find((e) => e.dstMode === "120000" && isDeclared(e.path, part.declaredFiles));
  if (symlink !== undefined) return `has a committed symlink (mode 120000) at ${symlink.path}, under a declared folder, so it is not merged`;
  let changes: WorkingTreeChanges;
  let beside: readonly string[];
  try {
    changes = await workingTreeChanges(part.worktreePath, OSA_EXCLUDES);
    beside = [...((await outsideState(part.worktreePath))?.files.keys() ?? [])];
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    return `could not check its worktree: ${errorLine(err)}`;
  }
  if (changes.hasAny) return `has ${describeChanges(changes)} outside ${OSA_DIR_NAME}, which would not be merged`;
  if (beside.length > 0) return `changed ${beside.slice(0, 5).join(", ")} outside the project's folder, which would not be merged`;
  const outside = report.changedFiles.find((file) => !isDeclared(file, part.declaredFiles));
  if (outside !== undefined) return `changed ${outside}, which is not among its declared files`;
  if (report.changedFiles.length === 0) return null;
  const ignored = await runProcess({
    command: "git",
    args: ["check-ignore", "-z", "--stdin"],
    cwd: input.repoDir,
    stdin: report.changedFiles.map((file) => `${file}\0`).join(""),
    timeoutMs: GIT_TIMEOUT_MS,
  });
  if (ignored.exitCode !== 0 && ignored.exitCode !== 1) return `could not check the main repository's ignore rules: ${firstLine(ignored.stderr)}`;
  const local = ignored.stdout.split("\0").find((file) => file !== "");
  if (local !== undefined) return `changed ${local}, which the main repository ignores, so merging it could overwrite a local copy`;
  return null;
}

/** Every check that comes before a merge, in order: the first reason it stops, or the parts' tips. Reads only. */
async function checkBeforeMerge(input: CombineInput, reports: Map<PartLetter, PartCheck>): Promise<{ readonly reason: string } | { readonly tips: readonly string[] }> {
  if (input.parts.length === 0) return { reason: "There are no parts to combine." };

  const letters = input.parts.map((part) => part.letter);
  const repeated = letters.find((letter, i) => letters.indexOf(letter) !== i);
  if (repeated !== undefined) return { reason: `Part ${repeated} appears twice in the parts, so nothing was merged.` };

  const declared = declaredProblem(input.parts);
  if (declared !== null) return { reason: declared };

  try {
    const problems: string[] = [];
    for (const part of input.parts) {
      const report: PartCheck = { changedFiles: [], tipSha: null, problem: null };
      reports.set(part.letter, report);
      const problem = await partProblem(input, part, report);
      if (problem !== null) {
        report.problem = `Part ${part.letter} ${problem}`;
        problems.push(report.problem);
      }
    }
    if (problems.length > 0) return { reason: `${problems[0] ?? ""}. The parts are not merged, and every part's worktree and branch are kept.` };
  } catch (err) {
    if (!(err instanceof RunCancelledError)) throw err;
    return { reason: "The run was cancelled before the merge, so nothing was merged, and every part's worktree and branch are kept." };
  }

  const tips = input.parts.flatMap((part) => {
    const tip = reports.get(part.letter)?.tipSha;
    return tip ? [tip] : [];
  });
  if (tips.length !== input.parts.length) return { reason: "A part's tip could not be read, so nothing was merged, and every part's worktree and branch are kept." };
  return { tips };
}

/**
 * Runs every check `combineParts` makes before it merges (the declared sets, and for each part: its branch and tip, the base, the registry entry, the
 * declared paths on disk, its committed symlinks, its worktree, its changed files against its declared files and the main repository's ignore rules)
 * without merging anything. For a merge made earlier, which must still pass them. Reads only; a refusal names the first problem.
 */
export async function checkParts(input: CombineInput): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  const checked = await checkBeforeMerge(input, new Map());
  return "reason" in checked ? { ok: false, reason: checked.reason } : { ok: true };
}

/**
 * Checks every part's actual changes against its declared files, then merges the parts in declared order, uncommitted. Returns the union of the
 * changed files on success. Any failed check, or a failed merge, returns a stop result: nothing is merged and every part is kept.
 */
export async function combineParts(input: CombineInput, deps: CombineDeps = {}): Promise<CombineResult> {
  const reports = new Map<PartLetter, PartCheck>();
  const finish = (reason: string): CombineResult => ({
    ok: false,
    reason,
    parts: input.parts.map((part) => ({
      letter: part.letter,
      branch: part.branch,
      worktreePath: part.worktreePath,
      declaredFiles: part.declaredFiles,
      changedFiles: reports.get(part.letter)?.changedFiles ?? [],
      problem: reports.get(part.letter)?.problem ?? null,
    })),
  });
  const checked = await checkBeforeMerge(input, reports);
  if ("reason" in checked) return finish(checked.reason);
  const tips = checked.tips;
  await deps.afterChecks?.(input.repoDir);

  const merged = await mergeBranches(input.repoDir, input.baseSha, tips, deps);
  if (!merged.ok) return finish(merged.reason);

  await deps.beforeStagedCheck?.(input.repoDir);
  const expected = new Set(input.parts.flatMap((part) => reports.get(part.letter)?.changedFiles ?? []));
  const staged = await gitUninterruptible(input.repoDir, ["diff", "--cached", "--no-renames", "--name-only", "-z", "HEAD", "--", "."]);
  if (staged.exitCode !== 0) {
    return finish(`The staged files could not be read: ${firstLine(staged.stderr)}. ${await abortMerge(input.repoDir)}`);
  }
  const actual = new Set(staged.stdout.split("\0").filter((p) => p !== "").map(await outsideCancelScope(() => projectNames(input.repoDir))));
  const extra = [...actual].filter((p) => !expected.has(p)).sort();
  const missing = [...expected].filter((p) => !actual.has(p)).sort();
  if (extra.length > 0 || missing.length > 0) {
    const differences: string[] = [];
    if (extra.length > 0) differences.push(`stages ${extra.join(", ")}, which no part changed`);
    if (missing.length > 0) differences.push(`does not stage ${missing.join(", ")}, which a part changed`);
    return finish(`The merge ${differences.join(", and ")}. ${await abortMerge(input.repoDir)}`);
  }
  if (currentRunCancelled()) return finish(`The run was cancelled during the merge, so nothing is kept merged. ${await abortMerge(input.repoDir)}`);
  return { ok: true, mergedFiles: [...expected].sort() };
}
