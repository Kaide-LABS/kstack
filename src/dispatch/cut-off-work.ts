// Which commits on the branch belong to a cut-off build turn, and whether OSA can show it.
//
// A turn that was cut off may already have committed. Those commits sit on the branch between the commit the turn first started from (`base`: the
// previous turn's `head_after`, or the phase's first slot's `head_before`) and HEAD. They are the turn's own work, so the resumed turn's record,
// its continuity checks, the commit-neutrality check and the reviewer's diff must all start at `base`, as they do for a turn that was never
// interrupted. But HEAD may also hold commits that are NOT the turn's (someone committed by hand after the stop, or after a crash), and counting
// those as the turn's work would let them pass the hash attestation (C5) and the neutrality check unseen.
//
// So OSA only counts the commits when it can show they are the turn's, from the build-turn ledger (`./turn-ledger.ts`): the ledger records where
// every attempt started (`head_before`) and where it stopped (`head_after`). The commits are PROVEN when the attempts of the turn chain from
// `base` to the HEAD that is there now, each starting where the one before stopped (or back at `base` after a rewind), and HEAD has not moved
// since the last stop. Commits OSA made itself after the stop (it wraps a stalled build up with a closing hand-over, a summary and the project memory) are
// recognised from `../verify/own-commits.ts` and are not unproven. An attempt OSA never saw stop (a crash, a restart), an entry written before `head_after` existed, a run with no ledger, or a
// HEAD that moved after the last recorded stop leaves the commits after that point UNPROVEN. Unproven commits are never counted on their own: the
// caller refuses, or a person accepts them by naming the HEAD they reviewed. A resumed attempt's entry carries `reconcile_from = base`, which
// vouches for everything up to its own `head_before` on a later resume (the earlier resume proved or had them accepted).
//
// Everything here only reads.

import { commitsBetween, isAncestor } from "../verify/git.ts";
import { readOwnCommits } from "../verify/own-commits.ts";
import type { TurnLedgerEntry } from "./turn-ledger.ts";

export interface CutOffWork {
  /** Where the turn first started: the commit its record is reconciled from. */
  readonly base: string;
  /** HEAD when this was assessed. */
  readonly head: string;
  /** Every commit from `base` (exclusive) to `head`, oldest first. Never empty: a turn with no commits has no `CutOffWork`. */
  readonly commits: readonly string[];
  /** The commits OSA cannot show belong to the turn, oldest first. Empty when proven. */
  readonly unproven: readonly string[];
  /** Why they are unproven, in plain words. Null when proven. */
  readonly why: string | null;
  /** True once a person named `head` as reviewed (set by the resume planner, never here). */
  readonly acceptedByPerson: boolean;
}

/** True when the turn's commits can be counted: all of them were proven, or a person accepted the unproven ones. */
export function cutOffWorkUsable(work: CutOffWork): boolean {
  return work.unproven.length === 0 || work.acceptedByPerson;
}

async function safeIsAncestor(repoDir: string, ancestor: string, descendant: string): Promise<boolean> {
  try {
    return await isAncestor(repoDir, ancestor, descendant);
  } catch {
    return false;
  }
}

const short = (oid: string): string => oid.slice(0, 10);

/**
 * Looks at the commits between `base` and `head` and the turn's recorded attempts (every ledger entry of the unfinished slot in its phase run).
 * Returns null when there are no commits (nothing to count and nothing to prove). Read-only.
 */
export async function assessCutOffWork(input: {
  readonly repoDir: string;
  readonly base: string;
  readonly head: string;
  readonly attempts: readonly TurnLedgerEntry[];
}): Promise<CutOffWork | null> {
  const { repoDir, base, head } = input;
  const commits = await commitsBetween(repoDir, base, head);
  if (commits.length === 0) return null;

  const attempts = [...input.attempts].sort((a, b) => a.turn_index - b.turn_index);
  // `cursor` is the last commit up to which every commit is vouched for. `exact` says the attempts seen so far end exactly at `cursor` (nothing
  // unseen was committed after it). `why` is the reason the chain is broken at its current end, or null when it is not.
  let cursor = base;
  let exact = true;
  let why: string | null = attempts.length === 0 ? "KStack has no record of an attempt of this turn (the run was recorded before KStack kept turn records)" : null;
  for (const attempt of attempts) {
    const label = `attempt ${String(attempt.turn_index)} of this turn`;
    if (exact && attempt.head_before === cursor) {
      // it started where the one before it stopped
    } else if (attempt.head_before === base) {
      cursor = base; // a rewind to the base: no commit lies between it and this start
    } else if (attempt.reconcile_from === base && (await safeIsAncestor(repoDir, base, attempt.head_before))) {
      cursor = attempt.head_before; // the resume that started it proved or had accepted everything up to here
    } else {
      exact = false;
      why = `${label} started at ${short(attempt.head_before)}, which is not where the attempt before it stopped (${short(cursor)}), so commits were made in between that KStack did not see`;
      continue;
    }
    cursor = attempt.head_before;
    exact = true;
    why = null;
    if (attempt.head_after === undefined) {
      exact = false;
      why = `KStack never saw ${label} stop (a crash or a restart), so it did not record where HEAD was then`;
    } else if (!(await safeIsAncestor(repoDir, attempt.head_before, attempt.head_after))) {
      exact = false;
      why = `${label} recorded a stop at ${short(attempt.head_after)}, which does not follow its start at ${short(attempt.head_before)}`;
    } else {
      cursor = attempt.head_after;
    }
  }
  if (why === null && cursor !== head) {
    why = `HEAD moved after KStack recorded where the last attempt of this turn stopped (${short(cursor)}; HEAD is now ${short(head)})`;
  }
  if (why === null && cursor === head) return { base, head, commits, unproven: [], why: null, acceptedByPerson: false };

  // What lies after the last commit the ledger vouches for is unproven, except the commits OSA's own commit function made.
  const tail = cursor !== base && (await safeIsAncestor(repoDir, cursor, head)) ? await commitsBetween(repoDir, cursor, head) : commits;
  const own = await readOwnCommits(repoDir);
  const unproven = tail.filter((c) => !own.has(c));
  if (unproven.length === 0) return { base, head, commits, unproven: [], why: null, acceptedByPerson: false };
  return { base, head, commits, unproven, why, acceptedByPerson: false };
}
