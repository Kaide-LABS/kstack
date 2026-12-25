// The read-only safety check run before a build is carried on at its unfinished turn.
//
// Resuming at a turn keeps every commit and file the interrupted phase left behind, so OSA must first be sure the repository is in a state it
// can build on: no git operation half done, no other git process holding the index, no unmerged files, a branch checked out, and every commit
// the resume relies on still on that branch. This module only looks. It never deletes a lock, aborts an operation or moves a ref, so a refusal
// leaves the repository exactly as it was (HEAD, refs, index and working tree). Every failing condition is reported, not only the first, each as
// one plain sentence the person can act on.

import { stat } from "node:fs/promises";
import { gitPathsOf, gitRefusal, hasUnmergedEntries, headState, isAncestor, isInsideWorkTree, projectPrefix, revParse } from "../verify/git.ts";

export interface ResumeSafetyInput {
  readonly repoDir: string;
  /** Commits HEAD must contain: the phase boundary commit and every reused completed turn's `repo.head_after`. */
  readonly requiredAncestors: readonly string[];
}

export type ResumeSafety = { readonly ok: true } | { readonly ok: false; readonly reasons: readonly string[] };

const MERGE = "a merge is in progress";
/** In a subfolder the abort also drops what is staged in the folders beside it, and a commit could make a merge without the parts' files. */
const MERGE_IN_SUBFOLDER =
  "if it is your own, finish it or abort it first. If KStack was stopped while it merged its parts, do not commit now: copy the files you have staged in other folders of this repository to a safe place, then run `git status` and `git merge --abort`, which deletes staged work in all folders";

/** git's sentinel for each operation that can be left half done, and how the person is told about it. */
const IN_PROGRESS: readonly (readonly [string, string])[] = [
  ["MERGE_HEAD", MERGE],
  ["CHERRY_PICK_HEAD", "a cherry-pick is in progress"],
  ["REVERT_HEAD", "a revert is in progress"],
  ["BISECT_LOG", "a bisect is in progress"],
  ["rebase-merge", "a rebase is in progress"],
  ["rebase-apply", "a rebase is in progress"],
];

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Read-only. Collects every failing condition (not only the first), each as one plain sentence. Never throws for a modelled condition. */
export async function checkResumeSafety(input: ResumeSafetyInput): Promise<ResumeSafety> {
  const { repoDir } = input;
  if (!(await isInsideWorkTree(repoDir))) {
    return { ok: false, reasons: [(await gitRefusal(repoDir)) ?? `the working tree ${repoDir} is missing or is not a git working tree`] };
  }
  const reasons: string[] = [];

  const paths = await gitPathsOf(repoDir, [...IN_PROGRESS.map(([name]) => name), "index.lock"]);
  const operations = new Set<string>();
  for (const [i, [, text]] of IN_PROGRESS.entries()) {
    if (await exists(paths[i] as string)) operations.add(text);
  }
  const inSubfolder = operations.size > 0 && (await projectPrefix(repoDir)) !== "";
  for (const text of operations) reasons.push(inSubfolder && text === MERGE ? `${text}; ${MERGE_IN_SUBFOLDER}` : `${text}; finish it or abort it first`);

  if (await exists(paths[IN_PROGRESS.length] as string)) {
    reasons.push(
      "another git process is running, or a stale .git/index.lock was left behind (for example by a stopped turn); delete it yourself if no git process is running",
    );
  }

  if (await hasUnmergedEntries(repoDir)) {
    reasons.push("the index has unmerged files; resolve or abort the conflict first");
  }

  const head = await headState(repoDir);
  if (head === "detached") {
    reasons.push("HEAD is detached; switch back to the build branch");
  } else if (head === "unborn") {
    reasons.push("the current branch has no commits");
  }

  if (head !== "unborn") {
    let headOid: string | null = null;
    try {
      headOid = await revParse(repoDir, "HEAD");
    } catch {
      headOid = null;
    }
    for (const oid of input.requiredAncestors) {
      let contained = false;
      if (headOid !== null) {
        try {
          contained = await isAncestor(repoDir, oid, headOid);
        } catch {
          contained = false;
        }
      }
      if (!contained) {
        reasons.push(`the current branch no longer contains commit ${oid.slice(0, 12)} that the build recorded (it was reset or switched)`);
      }
    }
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
