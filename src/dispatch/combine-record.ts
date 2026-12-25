// The combine commit, the combine record and its checks (SW5 build plan, step 6). Nothing here is wired into the pipeline yet.
//
// After parts-combine.ts has left a merge in progress, `commitCombine` commits it with a neutral message. It refuses, and changes nothing, unless
// exactly the merged files are staged and nothing under `.osa/` is. A commit hook that changes the merge is reported with the commit id; nothing is
// reset or amended.
//
// `writeCombineRecord` writes one OSA handoff record for the merge commit, in the same schema as the sequential turns, to
// `.osa/runs/<osaRunId>/combine/phase-<N>.json`, with a `.sha256` sidecar beside it (outside every phase handoff folder, so no reader of those folders
// sees it). Its attestations come from git, never from the agents: each part's `git diff --raw --no-renames base tip`, hashed over the raw bytes of
// the blob at the part's tip. The agents' own `artifacts_written` lists are a subset check only: a listed path that no part changed is a warning.
// `verifyCombineRecord` derives the same attestations again from the merge commit: the merge's change to every path must equal the part's change, every
// path the merge changed must be attested, the parents must be the base plus the merged part tips, the commits must be `git rev-list base..merge`, and
// the record must be the one stored (sidecar hash and bytes). Nothing is repaired or retried.
//
// Wiring contract for step 10 (also in the SW5 plan, section 8):
//   (i)   pass only a VerifiedCombineRecord, from `sealCombineSeed`, as the reviewer's `prev` record;
//   (ii)  refuse a reviewer-first plan when no VerifiedCombineRecord is given;
//   (iii) call `sealCombineSeed` again on resume, with the base the record was made from.
// A part's records are read from its worktree. `copyPartRecords` copies them to `.osa/runs/<osaRunId>/parts/<part>/handoff/<phase>/` before the
// worktree is removed. Nothing here removes a worktree.

import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { BoundaryViolationError, RelaySchemaError } from "../domain/errors.ts";
import { HandoffRecord, readHandoffRecord, writeHandoffRecord, type FileRef } from "../domain/relay.ts";
import { runProcess } from "../util/exec.ts";
import { sha256Bytes, sha256File } from "../util/hash.ts";
import { combineHashPath, combinePath, handoffPath, partCopyDir } from "../util/paths.ts";
import { assertNeutralCommits } from "../verify/commits.ts";
import { commitsBetween, currentBranch, isAncestor, isOsaPath, projectIndex, projectNames } from "../verify/git.ts";
import { gitUninterruptible } from "./parts-combine.ts";
import { partName, type PartLetter } from "./parts-index.ts";

const GIT_TIMEOUT_MS = 60_000;
/** The largest blob whose bytes are read. A larger one is refused, never hashed in part. */
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
/** The only modes a combined file may have: regular, and executable. A symlink (120000) or a submodule (160000) is refused. */
const SUPPORTED_MODES: ReadonlySet<string> = new Set(["100644", "100755"]);
/** The mode git reports for a path that does not exist on that side of a change. */
const MODE_ABSENT = "000000";
const KEPT = "Nothing was reset or amended.";

/** One part of a combined phase: the worktree its records were written in, and the phase run id they were written under. */
export interface CombineRecordPart {
  readonly letter: PartLetter;
  readonly phaseRunId: string;
  readonly worktreePath: string;
}

export type CommitCombineResult = { readonly ok: true; readonly commit: string } | { readonly ok: false; readonly reason: string };

export interface CommitCombineInput {
  readonly repoDir: string;
  readonly phase: number;
  /** The parts in declared order, named in the message. */
  readonly parts: readonly PartLetter[];
  /** The files parts-combine.ts reported as merged: exactly these, and no others, must be staged. */
  readonly mergedFiles: readonly string[];
}

export interface WriteCombineRecordInput {
  readonly repoDir: string;
  /** The OSA run whose `combine/` folder the record and its sidecar are written to. */
  readonly osaRunId: string;
  /** The phase run id the record carries (its `run_id`). */
  readonly runId: string;
  readonly phase: number;
  readonly turnIndex: number;
  /** The commit every part started from. */
  readonly baseSha: string;
  /** The merge commit made by {@link commitCombine}. */
  readonly mergeSha: string;
  readonly parts: readonly CombineRecordPart[];
}

export type WriteCombineRecordResult =
  | { readonly ok: true; readonly path: string; readonly record: HandoffRecord; readonly warnings: readonly string[] }
  | { readonly ok: false; readonly reason: string; readonly unreadable?: UnreadablePartRecord };

/** A part's record file that exists but does not pass the hand-over schema, with no later valid record of the part to replace it. */
export interface UnreadablePartRecord {
  readonly letter: PartLetter;
  /** The file name inside the part's handoff folder, for example `000-executor-kiro-cli.json`. */
  readonly name: string;
  /** The absolute path of the file in the part's worktree. */
  readonly path: string;
  /** The validator's own message, naming the field. */
  readonly problem: string;
}

export interface CombineVerifyInput {
  readonly repoDir: string;
  /** The OSA run whose `combine/` folder holds the record. */
  readonly osaRunId: string;
  readonly record: HandoffRecord;
  /** The phase run id the record must belong to. */
  readonly expectedRunId: string;
  /** The commit the combine started from: the record's `head_before` must be this, and the merge must contain it. */
  readonly baseSha: string;
}

/**
 * The outcome of {@link verifyCombineRecord}. Every list holds repo-relative paths; `reason` names them all in words, and is empty when `ok`.
 * `missing`: attested, but the merge does not change it. `mismatched`: the merge changes it differently from the part (content or mode, or a
 * deletion still present). `unattested`: changed by the merge but not attested. `unexpected`: attested, and present in the merge, but changed by no part.
 * `duplicated`: changed by, or attested by, more than one part.
 */
export interface CombineVerdict {
  readonly ok: boolean;
  readonly reason: string;
  readonly missing: readonly string[];
  readonly mismatched: readonly string[];
  readonly unattested: readonly string[];
  readonly unexpected: readonly string[];
  readonly duplicated: readonly string[];
}

declare const verifiedCombineBrand: unique symbol;

/**
 * A combine record that {@link verifyCombineRecord} has passed, as {@link sealCombineSeed} returns it. Only that function produces one.
 */
export type VerifiedCombineRecord = HandoffRecord & { readonly [verifiedCombineBrand]: true };

export type SealCombineSeedResult = { readonly ok: true; readonly record: VerifiedCombineRecord } | { readonly ok: false; readonly reason: string };

export interface CopyPartRecordsInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  readonly parts: readonly CombineRecordPart[];
}

export type CopyPartRecordsResult = { readonly ok: true; readonly copied: readonly string[] } | { readonly ok: false; readonly reason: string };

function refuse(reason: string): { readonly ok: false; readonly reason: string } {
  return { ok: false, reason };
}

async function git(cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>) {
  return runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS, ...(env !== undefined ? { env } : {}) });
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

function errorLine(err: unknown): string {
  return firstLine(err instanceof Error ? err.message : String(err));
}

function nulSeparated(text: string): string[] {
  return text.split("\0").filter((p) => p !== "");
}

function isMissing(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === "ENOENT";
}

async function mergeInProgress(repoDir: string): Promise<boolean> {
  return (await git(repoDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).exitCode === 0;
}

/** One path changed between two commits: its mode and blob after the change (`MODE_ABSENT` and an all-zero blob for a deletion). */
interface Change {
  readonly path: string;
  readonly mode: string;
  readonly sha: string;
}

/** The entries of `git diff --raw --no-renames -z`: a metadata field (`:oldmode newmode oldsha newsha status`), then the path. Pure. */
function parseRawChanges(text: string): Change[] {
  const fields = text.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i++) {
    const meta = fields[i] ?? "";
    if (!meta.startsWith(":")) continue;
    const path = fields[i + 1] ?? "";
    i++;
    const [, mode = "", , sha = ""] = meta.slice(1).split(" ");
    if (path !== "") changes.push({ path, mode, sha });
  }
  return changes;
}

async function changesBetween(repoDir: string, from: string, to: string): Promise<Change[]> {
  const diff = await git(repoDir, ["diff", "--raw", "--no-renames", "-z", from, to]);
  if (diff.exitCode !== 0) throw new Error(`git diff ${from} ${to} failed: ${firstLine(diff.stderr)}`);
  const nameOf = await projectNames(repoDir);
  return parseRawChanges(diff.stdout).map((c) => ({ ...c, path: nameOf(c.path) }));
}

/** The problem with a change's mode, or null when it may be combined. Pure. */
function modeProblem(change: Change): string | null {
  if (change.mode === MODE_ABSENT || SUPPORTED_MODES.has(change.mode)) return null;
  if (change.mode === "120000") return `${change.path} is a symlink (mode 120000), which is not combined`;
  return `${change.path} has mode ${change.mode}, which is not combined`;
}

/**
 * The raw bytes of a blob. Read through `git cat-file blob` with the bytes kept exact (`binaryStdout`), so a binary file hashes as it is stored. Throws
 * with a reason when the blob is larger than {@link MAX_BLOB_BYTES} or cannot be read.
 */
async function blobBytes(repoDir: string, sha: string, path: string): Promise<Buffer> {
  const size = await git(repoDir, ["cat-file", "-s", sha]);
  if (size.exitCode !== 0) throw new Error(`${path} could not be read: ${firstLine(size.stderr)}`);
  const bytes = Number(size.stdout.trim());
  if (bytes > MAX_BLOB_BYTES) throw new Error(`${path} is larger than 64 MB (${String(bytes)} bytes), so it cannot be attested`);
  const result = await runProcess({
    command: "git",
    args: ["cat-file", "blob", sha],
    cwd: repoDir,
    timeoutMs: GIT_TIMEOUT_MS,
    maxOutputBytes: MAX_BLOB_BYTES,
    binaryStdout: true,
  });
  if (result.exitCode !== 0) throw new Error(`${path} could not be read: ${firstLine(result.stderr)}`);
  const buffer = Buffer.from(result.stdout, "latin1");
  if (buffer.length !== bytes) throw new Error(`${path} could not be read whole`);
  return buffer;
}

async function existsAt(repoDir: string, rev: string, path: string): Promise<boolean> {
  return (await git(repoDir, ["cat-file", "-e", `${rev}:./${path}`])).exitCode === 0;
}

/** The commit message of the combine: fixed prose plus the phase and the parts, no attribution of any kind. Pure. */
export function combineCommitMessage(phase: number, parts: readonly PartLetter[]): string {
  return [
    `chore: combine the parts of phase ${String(phase)}`,
    "",
    `OSA built the parts of phase ${String(phase)} in their own worktrees and merged them here, in declared order (${parts.map((l) => `Part ${l}`).join(", ")}).`,
    "Each part's changes were checked against its declared files before the merge was made.",
    "",
    `phase: ${String(phase)}`,
    `parts: ${parts.join(", ")}`,
    "",
  ].join("\n");
}

/**
 * Commits the merge left in progress by parts-combine.ts, with a neutral message, and returns the merge commit. Refused, with nothing changed and
 * the merge still in progress (the caller aborts it, see parallel-phase.ts), when no merge is in progress, when a staged file is not one of `mergedFiles` (or lies under `.osa/`),
 * or when a merged file is not staged. The merge is never aborted here. Once the commit exists, nothing is reset or amended: a commit whose tree is not
 * the tree that was checked, or that fails the neutral-commit check, is reported with its id and left as it is.
 */
export async function commitCombine(input: CommitCombineInput): Promise<CommitCombineResult> {
  if (!(await mergeInProgress(input.repoDir))) return refuse("No merge is in progress in the main repository, so nothing was committed.");
  // The commit of a merge takes the whole index, so in a subfolder it is made from one without what the person has staged elsewhere.
  const own = await projectIndex(input.repoDir);
  try {
    return await commitMergeIn(input, own?.env);
  } finally {
    await own?.remove();
  }
}

async function commitMergeIn(input: CommitCombineInput, env: Readonly<Record<string, string>> | undefined): Promise<CommitCombineResult> {
  const { repoDir } = input;
  const staged = await git(repoDir, ["diff", "--cached", "--no-renames", "--name-only", "-z", "HEAD"], env);
  if (staged.exitCode !== 0) return refuse(`The staged files could not be read: ${firstLine(staged.stderr)}. Nothing was committed and the merge is still in progress.`);
  const stagedFiles = new Set(nulSeparated(staged.stdout).map(await projectNames(repoDir)));
  const merged = new Set(input.mergedFiles);
  const unrelated = [...stagedFiles].filter((p) => !merged.has(p) || isOsaPath(p)).sort();
  if (unrelated.length > 0) {
    return refuse(`Staged files that are not part of the merge (or lie under .osa/): ${unrelated.join(", ")}. Nothing was committed and the merge is still in progress.`);
  }
  const unstaged = [...merged].filter((p) => !stagedFiles.has(p)).sort();
  if (unstaged.length > 0) return refuse(`Merged files that are not staged: ${unstaged.join(", ")}. Nothing was committed and the merge is still in progress.`);
  const tree = await git(repoDir, ["write-tree"], env);
  if (tree.exitCode !== 0) return refuse(`The merged index could not be written as a tree: ${firstLine(tree.stderr)}. Nothing was committed and the merge is still in progress.`);
  const expectedTree = tree.stdout.trim();
  const before = (await git(repoDir, ["rev-parse", "HEAD"])).stdout.trim();
  // Never interrupted by the run's cancel, as the merge is not: a git commit killed part-way can leave index.lock and MERGE_HEAD behind.
  const committed = await gitUninterruptible(repoDir, ["commit", "--quiet", "-m", combineCommitMessage(input.phase, input.parts)], env);
  const after = await git(repoDir, ["rev-parse", "HEAD"]);
  const commit = after.stdout.trim();
  if (committed.exitCode !== 0) {
    const why = `git commit failed: ${firstLine(committed.stderr || committed.stdout) || "git printed nothing"}.`;
    if (after.exitCode !== 0 || commit === before) return refuse(`${why} Nothing was committed and the merge is still in progress.`);
    return refuse(`${why} But the merge was committed as ${commit}. ${KEPT} Check it with git show ${commit} before going on.`);
  }
  const committedTree = await git(repoDir, ["rev-parse", `${commit}^{tree}`]);
  if (committedTree.exitCode !== 0 || committedTree.stdout.trim() !== expectedTree) {
    return refuse(
      `The merge was committed as ${commit}, but its tree is not the tree that was checked (a commit hook may have changed files). ${KEPT} ` +
        `Check it with git show ${commit}; a combine record is not written for it.`,
    );
  }
  const notNeutral = await neutralCommitProblem(repoDir, commit);
  if (notNeutral !== null) return refuse(notNeutral);
  return { ok: true, commit };
}

/**
 * Why the merge commit `commit` fails the neutral-commit check (a commit hook may have added attribution), as the refusal `commitCombine` gives, or
 * null when it passes. A merge found at HEAD on resume is held to the same check before it is recorded.
 */
export async function neutralCommitProblem(repoDir: string, commit: string): Promise<string | null> {
  try {
    await assertNeutralCommits(repoDir, [commit]);
    return null;
  } catch (err) {
    if (err instanceof BoundaryViolationError) {
      return `The merge was committed as ${commit}, but ${err.message}. ${KEPT} Remove that commit yourself before going on; a combine record is not written for it.`;
    }
    throw err;
  }
}

interface OwnRecords {
  readonly records: readonly HandoffRecord[];
}

/** The turn number a record file name starts with (`000-executor-x.json` is 0), or null. */
function fileTurn(name: string): number | null {
  const m = /^(\d+)-/.exec(name);
  return m === null ? null : Number(m[1]);
}

/**
 * The part's own builder records, read from its worktree. A record counts only when its hand-over commit is in the part's history at its tip: a
 * turn that was discarded (rewound) keeps its file, but its commit is no longer in the history, so it attests nothing that the merge contains.
 */
async function ownRecords(repoDir: string, part: CombineRecordPart, phase: number, tip: string): Promise<OwnRecords | { readonly reason: string; readonly unreadable?: UnreadablePartRecord }> {
  const dir = dirname(handoffPath(part.worktreePath, part.phaseRunId, phase, 0, "executor", "x"));
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  } catch (err) {
    if (isMissing(err)) return { reason: `Part ${part.letter} has no handoff records in ${dir}.` };
    throw err;
  }
  const records: HandoffRecord[] = [];
  const bad: { readonly name: string; readonly err: unknown }[] = [];
  const goodTurns: number[] = [];
  for (const name of names) {
    try {
      records.push(await readHandoffRecord(`${dir}/${name}`));
      const turn = fileTurn(name);
      if (turn !== null) goodTurns.push(turn);
    } catch (err) {
      if (!(err instanceof RelaySchemaError)) return { reason: `Part ${part.letter}'s record ${name} could not be read: ${errorLine(err)}.` };
      bad.push({ name, err });
    }
  }
  // A file that failed validation in the part's own turn is left behind when that turn was asked again and its repair was written under a later turn
  // number. It is one the part has replaced, so it attests nothing; one with no later valid record after it is still a refusal.
  for (const { name, err } of bad) {
    const turn = fileTurn(name);
    if (turn !== null && goodTurns.some((g) => g > turn)) continue;
    // The reason keeps its first line, as before; the re-ask gets the validator's whole message, which names the field on its second line.
    return { reason: `Part ${part.letter}'s record ${name} could not be read: ${errorLine(err)}.`, unreadable: { letter: part.letter, name, path: `${dir}/${name}`, problem: err instanceof Error ? err.message : String(err) } };
  }
  const own: HandoffRecord[] = [];
  for (const record of records) {
    if (record.run_id !== part.phaseRunId || record.phase !== phase || record.role !== "executor") {
      return { reason: `Part ${part.letter} has a record that is not its own builder record of phase ${String(phase)} (run ${record.run_id}, role ${record.role}).` };
    }
    try {
      if (record.repo.head_after === tip || (await isAncestor(repoDir, record.repo.head_after, tip))) own.push(record);
    } catch (err) {
      return { reason: `Part ${part.letter}'s record for turn ${String(record.turn_index)} could not be checked against its tip: ${errorLine(err)}.` };
    }
  }
  if (own.length === 0) return { reason: `Part ${part.letter} has no record of its own work in its history.` };
  return { records: [...own].sort((x, y) => x.turn_index - y.turn_index) };
}

/** One part as the write sees it: its tip, the changes from the base to that tip, and its own records (none when it changed nothing). */
interface BuiltPart {
  readonly part: CombineRecordPart;
  readonly tip: string;
  readonly changes: readonly Change[];
  readonly records: readonly HandoffRecord[];
}

/**
 * The checks of a combine record against the merge commit `record.repo.head_after`, from git alone (the record file is not read). Returns every
 * problem and the lists of paths that fail, so the reason names each one. The structure is checked first: a merge whose shape is wrong is reported
 * without the per-path checks.
 */
async function checkMerge(repoDir: string, record: HandoffRecord, expectedRunId: string, baseSha: string): Promise<{ readonly problems: string[]; readonly lists: Omit<CombineVerdict, "ok" | "reason"> }> {
  const merge = record.repo.head_after;
  const problems: string[] = [];
  const counts = new Map<string, number>();
  for (const file of record.artifacts_written) counts.set(file.path, (counts.get(file.path) ?? 0) + 1);
  const lists = {
    missing: [] as string[],
    mismatched: [] as string[],
    unattested: [] as string[],
    unexpected: [] as string[],
    duplicated: [...counts].filter(([, n]) => n > 1).map(([path]) => path),
  };
  if (record.run_id !== expectedRunId) problems.push(`The combine record belongs to run ${record.run_id}, not ${expectedRunId}.`);
  if (record.repo.head_before !== baseSha) problems.push(`The record's head_before ${record.repo.head_before} is not the base ${baseSha}.`);
  if (lists.duplicated.length > 0) problems.push(`Attested by more than one part: ${lists.duplicated.sort().join(", ")}.`);

  const shape = await mergeShape(repoDir, merge, baseSha);
  if ("problem" in shape) {
    problems.push(shape.problem);
    return { problems, lists: finish(lists) };
  }

  try {
    const commits = await commitsBetween(repoDir, baseSha, merge);
    if (commits.join(" ") !== record.repo.commits.join(" ")) problems.push(`The record's commits are not the merge's commits (git rev-list ${baseSha}..${merge}).`);

    const union = new Map<string, Change>();
    const twice = new Set<string>();
    for (const tip of shape.tips) {
      for (const change of await changesBetween(repoDir, baseSha, tip)) {
        const problem = modeProblem(change);
        if (problem !== null) problems.push(problem);
        if (union.has(change.path)) twice.add(change.path);
        else union.set(change.path, change);
      }
    }
    if (twice.size > 0) {
      const names = [...twice].sort();
      problems.push(`Changed by more than one part: ${names.join(", ")}.`);
      lists.duplicated = [...new Set([...lists.duplicated, ...names])].sort();
    }

    const mergeChanges = new Map((await changesBetween(repoDir, baseSha, merge)).map((c) => [c.path, c] as const));
    for (const [path, change] of union) {
      const actual = mergeChanges.get(path);
      if (actual === undefined) {
        if (change.mode === MODE_ABSENT) lists.mismatched.push(path);
        else lists.missing.push(path);
      } else if (actual.mode !== change.mode || actual.sha !== change.sha) {
        lists.mismatched.push(path);
      }
    }
    for (const path of mergeChanges.keys()) if (!union.has(path)) lists.unattested.push(path);

    const listedPaths = new Set<string>();
    for (const file of record.artifacts_written) {
      listedPaths.add(file.path);
      const change = union.get(file.path);
      if (change === undefined) {
        if (await existsAt(repoDir, merge, file.path)) lists.unexpected.push(file.path);
        else lists.missing.push(file.path);
        continue;
      }
      if (change.mode === MODE_ABSENT) {
        lists.unexpected.push(file.path);
        continue;
      }
      try {
        if (sha256Bytes(await blobBytes(repoDir, change.sha, file.path)) !== file.sha256) lists.mismatched.push(file.path);
      } catch (err) {
        problems.push(`${errorLine(err)}.`);
      }
    }
    for (const [path, change] of union) if (change.mode !== MODE_ABSENT && !listedPaths.has(path)) lists.unattested.push(path);
  } catch (err) {
    problems.push(`The merge's changes could not be read: ${errorLine(err)}.`);
  }

  const named = (label: string, paths: readonly string[]): string[] => (paths.length > 0 ? [`${label}: ${[...new Set(paths)].sort().join(", ")}.`] : []);
  problems.push(
    ...named("Attested but missing from the merge", lists.missing),
    ...named("Differs from the merge (content, mode, or a deletion still present)", lists.mismatched),
    ...named("Changed by the merge but attested by no part", lists.unattested),
    ...named("Attested but changed by no part", lists.unexpected),
  );
  return { problems, lists: finish(lists) };
}

function finish(lists: { missing: string[]; mismatched: string[]; unattested: string[]; unexpected: string[]; duplicated: string[] }): Omit<CombineVerdict, "ok" | "reason"> {
  return {
    missing: [...new Set(lists.missing)].sort(),
    mismatched: [...new Set(lists.mismatched)].sort(),
    unattested: [...new Set(lists.unattested)].sort(),
    unexpected: [...new Set(lists.unexpected)].sort(),
    duplicated: [...new Set(lists.duplicated)].sort(),
  };
}

/** The shape of the merge: its tips (every parent after the base), or the problem with its shape. Never throws. */
async function mergeShape(repoDir: string, merge: string, baseSha: string): Promise<{ readonly tips: readonly string[] } | { readonly problem: string }> {
  try {
    const listed = await git(repoDir, ["rev-list", "--parents", "-n", "1", merge]);
    if (listed.exitCode !== 0) return { problem: `The merge commit ${merge} could not be read.` };
    const parents = listed.stdout.trim().split(/\s+/).slice(1);
    if (parents.length < 2) return { problem: `${merge} is not a merge commit.` };
    if (!(await isAncestor(repoDir, baseSha, merge))) return { problem: `The base ${baseSha} is not in the history of ${merge}.` };
    if (parents[0] !== baseSha) return { problem: `The first parent of ${merge} is not the base ${baseSha}.` };
    if (new Set(parents).size !== parents.length) return { problem: `${merge} lists a parent more than once.` };
    return { tips: parents.slice(1) };
  } catch (err) {
    return { problem: `The merge commit could not be checked: ${errorLine(err)}.` };
  }
}

/**
 * Writes the combine record of the merge commit `mergeSha`, to `.osa/runs/<osaRunId>/combine/phase-<N>.json`, with its `.sha256` sidecar. Its
 * `artifacts_written` is what git says the parts changed, hashed at each part's tip; the agents' own lists are checked only as a subset, and an
 * attested path that no part changed is a warning. Refused, and nothing written, when a part's records cannot be read, the parts' specs differ, a path
 * is changed by two parts or attested by two, a blob is larger than 64 MB, the merge's parents are not the base and the parts' tips, the record would
 * not be valid, or {@link checkMerge} fails on it. An existing record or sidecar is never overwritten.
 */
export async function writeCombineRecord(input: WriteCombineRecordInput): Promise<WriteCombineRecordResult> {
  const { repoDir, phase, baseSha, mergeSha } = input;
  if (input.parts.length === 0) return refuse("There are no parts, so no combine record was written.");

  const built: BuiltPart[] = [];
  for (const part of input.parts) {
    const head = await git(part.worktreePath, ["rev-parse", "HEAD"]);
    if (head.exitCode !== 0) return refuse(`Part ${part.letter}'s tip could not be read: ${firstLine(head.stderr)}. No combine record was written.`);
    const tip = head.stdout.trim();
    if (tip === baseSha) {
      built.push({ part, tip, changes: [], records: [] });
      continue;
    }
    const own = await ownRecords(repoDir, part, phase, tip);
    if (!("records" in own)) return { ...refuse(`${own.reason} No combine record was written.`), ...(own.unreadable !== undefined ? { unreadable: own.unreadable } : {}) };
    try {
      built.push({ part, tip, changes: await changesBetween(repoDir, baseSha, tip), records: own.records });
    } catch (err) {
      return refuse(`Part ${part.letter}'s changes could not be read: ${errorLine(err)}. No combine record was written.`);
    }
  }
  const changed = built.filter((b) => b.tip !== baseSha);
  if (changed.length === 0) return refuse("No part changed anything, so there is no merge to record and no combine record was written.");

  const shape = await mergeShape(repoDir, mergeSha, baseSha);
  if ("problem" in shape) return refuse(`${shape.problem} No combine record was written.`);
  const expectedTips = new Set(changed.map((b) => b.tip));
  if (shape.tips.length !== expectedTips.size || shape.tips.some((t) => !expectedTips.has(t))) {
    return refuse("The merge's parents are not the base and the parts' tips, so no combine record was written.");
  }

  const records = changed.flatMap((b) => b.records);
  const spec = records[0]?.spec_ref;
  if (spec === undefined) return refuse("The parts have no records, so no combine record was written.");
  if (records.some((r) => r.spec_ref.path !== spec.path || r.spec_ref.sha256 !== spec.sha256)) {
    return refuse("The parts' records do not all work the same phase spec, so no combine record was written.");
  }

  const attestedBy = new Map<string, PartLetter>();
  const warnings: string[] = [];
  for (const b of changed) {
    const touched = new Set(b.changes.map((c) => c.path));
    for (const record of b.records) {
      for (const file of record.artifacts_written) {
        const other = attestedBy.get(file.path);
        if (other !== undefined && other !== b.part.letter) {
          return refuse(`${file.path} is attested by Part ${other} and Part ${b.part.letter}; the parts must not share a file, so no combine record was written.`);
        }
        attestedBy.set(file.path, b.part.letter);
        const note = `Part ${b.part.letter} attested ${file.path}, which its own commits do not change; the combine record does not list it.`;
        if (!touched.has(file.path) && !warnings.includes(note)) warnings.push(note);
      }
    }
  }

  const changedBy = new Map<string, PartLetter>();
  const artifacts: FileRef[] = [];
  for (const b of changed) {
    for (const change of b.changes) {
      const other = changedBy.get(change.path);
      if (other !== undefined) {
        return refuse(`${change.path} is changed by Part ${other} and Part ${b.part.letter}; the parts must not share a file, so no combine record was written.`);
      }
      changedBy.set(change.path, b.part.letter);
      const problem = modeProblem(change);
      if (problem !== null) return refuse(`${problem}. No combine record was written.`);
      if (change.mode === MODE_ABSENT) continue;
      try {
        artifacts.push({ path: change.path, sha256: sha256Bytes(await blobBytes(repoDir, change.sha, change.path)) });
      } catch (err) {
        return refuse(`${errorLine(err)}. No combine record was written.`);
      }
    }
  }
  artifacts.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));

  let commits: readonly string[];
  let branch: string;
  try {
    commits = await commitsBetween(repoDir, baseSha, mergeSha);
    branch = await currentBranch(repoDir);
  } catch (err) {
    return refuse(`The merge's commits could not be read: ${errorLine(err)}. No combine record was written.`);
  }
  const latest = records.reduce((best, r) => (Date.parse(r.completed_at) > Date.parse(best.completed_at) ? r : best));
  const started = records.reduce((best, r) => (Date.parse(r.started_at) < Date.parse(best.started_at) ? r : best)).started_at;
  const letters = changed.map((b) => b.part.letter);
  const candidate = {
    schema_version: 1,
    run_id: input.runId,
    phase,
    turn_index: input.turnIndex,
    role: "executor",
    provider: latest.provider,
    model_tier: latest.model_tier,
    started_at: started,
    completed_at: latest.completed_at,
    repo: { branch, head_before: baseSha, head_after: mergeSha, commits: [...commits] },
    spec_ref: { path: spec.path, sha256: spec.sha256 },
    artifacts_read: [],
    artifacts_written: artifacts,
    status: "completed",
    work_done: `Combined the parts of phase ${String(phase)} (${letters.join(", ")}) into ${mergeSha}. OSA's own record: its attestations come from git, and every hash was re-derived from the merge commit.`,
    next_steps: [],
    open_questions: [],
    halt: null,
  };
  const parsed = HandoffRecord.safeParse(candidate);
  if (!parsed.success) return refuse(`The combine record does not match the handoff schema, so none was written: ${z.prettifyError(parsed.error)}`);
  const check = await checkMerge(repoDir, parsed.data, input.runId, baseSha);
  if (check.problems.length > 0) return refuse(`The merge does not match what the parts changed, so no combine record was written. ${check.problems.join(" ")}`);

  const path = combinePath(repoDir, input.osaRunId, phase);
  const sidecar = combineHashPath(repoDir, input.osaRunId, phase);
  if (existsSync(path) || existsSync(sidecar)) {
    return refuse(`${path} already exists, so it was not overwritten and no combine record was written.`);
  }
  await writeHandoffRecord(path, parsed.data);
  await writeFile(sidecar, `${await sha256File(path)}\n`, { flag: "wx" });
  return { ok: true, path, record: parsed.data, warnings };
}

/**
 * The record file and its sidecar must be exactly the record given: the sidecar holds the SHA-256 of the file's bytes, and the file must parse to the
 * record. The first problem, or null. Reads only.
 */
async function storedProblem(repoDir: string, osaRunId: string, record: HandoffRecord): Promise<string | null> {
  const path = combinePath(repoDir, osaRunId, record.phase);
  const sidecar = combineHashPath(repoDir, osaRunId, record.phase);
  let stored: string;
  try {
    stored = (await readFile(sidecar, "utf8")).trim();
  } catch (err) {
    return isMissing(err) ? `The combine record's sidecar ${sidecar} is missing, so the record is not trusted.` : `The sidecar ${sidecar} could not be read: ${errorLine(err)}.`;
  }
  let actual: string;
  try {
    actual = await sha256File(path);
  } catch (err) {
    return isMissing(err) ? `The combine record ${path} is missing.` : `The combine record ${path} could not be read: ${errorLine(err)}.`;
  }
  if (actual !== stored) return `The combine record ${path} does not match its sidecar ${sidecar}.`;
  let onDisk: HandoffRecord;
  try {
    onDisk = await readHandoffRecord(path);
  } catch (err) {
    return `The combine record ${path} could not be read: ${errorLine(err)}.`;
  }
  if (!isDeepStrictEqual(onDisk, record)) return `The record given does not match the one stored at ${path}.`;
  return null;
}

/**
 * Re-checks a combine record against the merge commit `record.repo.head_after`, and against the stored record and its sidecar. Reads only; never
 * repairs or retries. Passes only when: the record belongs to `expectedRunId` and starts from `baseSha`; the merge is a merge whose first parent is the
 * base and whose other parents are the parts' tips; `commits` is `git rev-list base..merge`; for every path a part changed, the merge changed it the same
 * way (content, mode, or deletion); every path the merge changed is attested; every attested path is one a part changed, with the hash of its blob; no
 * path is attested or changed twice; and the stored record matches its sidecar.
 */
export async function verifyCombineRecord(input: CombineVerifyInput): Promise<CombineVerdict> {
  const check = await checkMerge(input.repoDir, input.record, input.expectedRunId, input.baseSha);
  const stored = await storedProblem(input.repoDir, input.osaRunId, input.record);
  const problems = stored === null ? check.problems : [...check.problems, stored];
  return { ok: problems.length === 0, reason: problems.join(" "), ...check.lists };
}

export type RestoreSidecarResult = { readonly ok: true; readonly restored: boolean } | { readonly ok: false; readonly reason: string };

/**
 * A combine record written, then cut off before its sidecar (a crash between the two writes) has no sidecar, and `sealCombineSeed` would refuse it for
 * ever. When the record exists without its sidecar, and the record verifies against git (the same checks as {@link verifyCombineRecord}, without the
 * sidecar), the sidecar is written from the record's bytes. Otherwise nothing is written and the reason is given. The record is never rewritten, and an
 * existing sidecar is never touched (it is checked by {@link sealCombineSeed}).
 */
export async function restoreCombineSidecar(input: CombineVerifyInput): Promise<RestoreSidecarResult> {
  const path = combinePath(input.repoDir, input.osaRunId, input.record.phase);
  const sidecar = combineHashPath(input.repoDir, input.osaRunId, input.record.phase);
  if (existsSync(sidecar)) return { ok: true, restored: false };
  if (!existsSync(path)) return refuse(`The combine record ${path} is missing, so no sidecar was written.`);
  let onDisk: HandoffRecord;
  try {
    onDisk = await readHandoffRecord(path);
  } catch (err) {
    return refuse(`The combine record ${path} could not be read: ${errorLine(err)}. No sidecar was written.`);
  }
  if (!isDeepStrictEqual(onDisk, input.record)) return refuse(`The record given does not match the one stored at ${path}, so no sidecar was written.`);
  const check = await checkMerge(input.repoDir, input.record, input.expectedRunId, input.baseSha);
  if (check.problems.length > 0) {
    return refuse(`The combine record ${path} has no sidecar and does not verify against git, so it is not trusted and no sidecar was written. ${check.problems.join(" ")}`);
  }
  try {
    await writeFile(sidecar, `${await sha256File(path)}\n`, { flag: "wx" });
  } catch (err) {
    return refuse(`The sidecar ${sidecar} could not be written: ${errorLine(err)}.`);
  }
  return { ok: true, restored: true };
}

/**
 * The only way to obtain a {@link VerifiedCombineRecord}: runs {@link verifyCombineRecord} and returns the record branded, or the reason it failed. Step 10
 * calls it for the reviewer's `prev` record, and again on resume.
 */
export async function sealCombineSeed(input: CombineVerifyInput): Promise<SealCombineSeedResult> {
  const verdict = await verifyCombineRecord(input);
  if (!verdict.ok) return { ok: false, reason: verdict.reason };
  return { ok: true, record: input.record as VerifiedCombineRecord };
}

/**
 * Copies each part's own handoff records from its worktree into the main repository's `.osa/runs/<osaRunId>/parts/<part>/handoff/<phase>/`, so they
 * outlive the worktree's removal. An identical copy already there is skipped; a different one is never overwritten, and the copy stops there. No
 * worktree is touched or removed.
 */
export async function copyPartRecords(input: CopyPartRecordsInput): Promise<CopyPartRecordsResult> {
  const copied: string[] = [];
  for (const part of input.parts) {
    const from = dirname(handoffPath(part.worktreePath, part.phaseRunId, input.phase, 0, "executor", "x"));
    const to = partCopyDir(input.repoDir, input.osaRunId, partName(input.phase, part.letter), input.phase);
    let names: string[];
    try {
      names = (await readdir(from)).filter((n) => n.endsWith(".json")).sort();
    } catch (err) {
      if (isMissing(err)) continue;
      return refuse(`Part ${part.letter}'s handoff records could not be read: ${errorLine(err)}. Copied so far: ${copied.length}.`);
    }
    for (const name of names) {
      const bytes = await readFile(`${from}/${name}`);
      const target = `${to}/${name}`;
      if (existsSync(target)) {
        if (!(await readFile(target)).equals(bytes)) {
          return refuse(`${target} already exists with different content, so it was not overwritten. Copied so far: ${copied.length}.`);
        }
        continue;
      }
      await mkdir(to, { recursive: true });
      await writeFile(target, bytes, { flag: "wx" });
      copied.push(target);
    }
  }
  return { ok: true, copied };
}
