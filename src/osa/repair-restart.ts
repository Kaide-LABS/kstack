// Carrying on when the repair turn after joining, or the reviewer after it, was cut off with commits of its own on the join (docs/osa/TWO_BUILDERS_PLAN.md,
// section 4). Its commits are kept on a side branch, the project goes back to the join, and the caller repeats the test run, the repair and the review. That
// costs at most the repeated turns and needs no new record. A reviewer that was killed after a commit goes back too: nothing says whether it had finished, so
// its commits count for nothing, and only a new review can say that the work is sound.
//
// Only commits of the review attempt are taken off. They must be shown to be that: the last attempt has a repair turn or a killed reviewer in the build-turn
// ledger, and every commit after the join was made by KStack or by an AI tool it started (git's own log of the branch, `foreignCommits`). A reviewer that
// KStack saw end leaves commits that a person judges. The project must be on the branch that was joined, and a finished turn must have left nothing uncommitted. Anything else is left exactly where
// it is, with the reason. What the cut-off turn itself left uncommitted is kept by `resetHard`, which says how to bring it back. A file that was changed after
// the build had stopped is not the turn's: a person has it open, so nothing is moved.

import { stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { liveTurnsPath } from "../dispatch/live-turn.ts";
import { readTurnLedger, type TurnLedgerEntry } from "../dispatch/turn-ledger.ts";
import type { HandoffRecord } from "../domain/relay.ts";
import { runProcess } from "../util/exec.ts";
import { OSA_DIR_NAME, worktreeRunPrefix } from "../util/paths.ts";
import { branchOn, commitSummaries, commitsBetween, foreignCommits, isAncestor, resetHard, revParse, uncommittedPaths, workingTreeChanges } from "../verify/git.ts";
import { keptNote } from "../verify/kept.ts";

const GIT_TIMEOUT_MS = 60_000;
const MAX_SIDE_BRANCHES = 100;
/** The live record of a running turn is written every 5 s, and once more when the turn ends. A change this much later than its last write came after the turn. */
const AFTER_TURN_MS = 8_000;

export type RepairRestart =
  /** There was no repair turn to go back over: the caller stops as it did before. */
  | { readonly kind: "no_repair" }
  | { readonly kind: "refused"; readonly why: string }
  | { readonly kind: "restarted"; readonly branch: string; readonly commits: number; /** The turn that was cut off. */ readonly cutOff: "repair" | "review"; readonly told: readonly string[] };

export interface RepairRestartInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly phase: number;
  /** The combine record: its `head_after` is the join, its branch the one that was joined. */
  readonly record: HandoffRecord;
  /** The phase run id of the last review attempt. */
  readonly attemptRunId: string;
}

async function listed(repoDir: string, commits: readonly string[]): Promise<string> {
  const shown = (await commitSummaries(repoDir, commits.slice(0, 5))).map((c) => `${c.id} ${c.subject}`).join("; ");
  return `${shown}${commits.length > 5 ? ` and ${String(commits.length - 5)} more` : ""}`;
}

/** The files among `paths` that were changed after KStack last saw a turn of the run at work. For a deleted file its folder tells. None without a live record. */
async function changedAfterStop(repoDir: string, osaRunId: string, paths: readonly string[]): Promise<string[]> {
  const seen = await stat(liveTurnsPath(repoDir, osaRunId)).then((s) => s.mtimeMs, () => null);
  if (seen === null) return [];
  const changedAt = (path: string): Promise<number> => stat(path).then((s) => Math.max(s.mtimeMs, s.ctimeMs), () => stat(dirname(path)).then((s) => s.mtimeMs, () => 0));
  const times = await Promise.all(paths.map((path) => changedAt(join(repoDir, path))));
  return paths.filter((_path, i) => (times[i] as number) > seen + AFTER_TURN_MS);
}

/** Puts a branch of its own on `tip` and returns its name. A branch that an earlier, cut-off attempt already put there is used again. */
async function keepOnSideBranch(input: RepairRestartInput, tip: string): Promise<string | null> {
  const git = (args: readonly string[]) => runProcess({ command: "git", args, cwd: input.repoDir, timeoutMs: GIT_TIMEOUT_MS });
  for (let n = 1; n <= MAX_SIDE_BRANCHES; n += 1) {
    const name = `osa/${worktreeRunPrefix(input.osaRunId)}/repair-p${String(input.phase)}-${String(n)}`;
    const there = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
    if (there.exitCode === 0) {
      if (there.stdout.trim() === tip) return name;
      continue;
    }
    const made = await git(["branch", "--no-track", name, tip]);
    return made.exitCode === 0 ? name : null;
  }
  return null;
}

/** Goes back to the join when only the cut-off repair turn's own commits lie on it. A refusal changes nothing, and what git cannot answer is a refusal. */
export async function restartFromJoin(input: RepairRestartInput): Promise<RepairRestart> {
  try {
    return await goBack(input);
  } catch (err) {
    return { kind: "refused", why: err instanceof Error ? err.message : String(err) };
  }
}

async function goBack(input: RepairRestartInput): Promise<RepairRestart> {
  const { repoDir, osaRunId, record } = input;
  const join = record.repo.head_after;
  const refuse = (why: string): RepairRestart => ({ kind: "refused", why });
  let turns: readonly TurnLedgerEntry[];
  try {
    turns = ((await readTurnLedger(repoDir, osaRunId))?.entries ?? []).filter((e) => e.phase_run_id === input.attemptRunId).sort((a, b) => a.turn_index - b.turn_index);
  } catch {
    return { kind: "no_repair" };
  }
  const review = turns.find((e) => e.archetype === "reviewer");
  const killedReview = turns.at(-1)?.archetype === "reviewer" && turns.at(-1)?.state === "started";
  if (!killedReview && !turns.some((e) => e.purpose === "fix")) return { kind: "no_repair" };

  const head = await revParse(repoDir, "HEAD");
  const branch = await branchOn(repoDir);
  const joinedOn = record.repo.branch === "HEAD" ? null : record.repo.branch;
  if (branch !== joinedOn) return refuse(`the project is on ${branch === null ? "no branch" : `branch ${branch}`} now, not on ${joinedOn === null ? "the commit without a branch" : joinedOn}, where the parts were joined`);
  if (!(await isAncestor(repoDir, join, head))) return refuse(`${branch ?? "HEAD"} no longer contains the join`);
  const foreign = await foreignCommits(repoDir, join);
  if (foreign.length > 0) return refuse(`${String(foreign.length)} commit(s) on it were not made by this build: ${await listed(repoDir, foreign)}`);
  if (!killedReview && review !== undefined && review.head_before !== head) return refuse("the reviewer had already committed on it, after the repair");
  // A turn that had ended left its work committed, so what lies uncommitted then is not its own. What KStack writes about the run itself does not count.
  const cutOff = turns.at(-1)?.state !== "completed";
  const loose = (await uncommittedPaths(repoDir, [OSA_DIR_NAME])).map((p) => p.path).filter((p) => !p.startsWith(`runs/${osaRunId}/`));
  if (!cutOff && loose.length > 0) return refuse(`the project has changes that are not committed and that this build did not leave: ${loose.slice(0, 5).join(", ")}${loose.length > 5 ? ` and ${String(loose.length - 5)} more` : ""}`);
  // Going back leaves files that git does not know where they are, so only the others count.
  const unknown = new Set((await workingTreeChanges(repoDir, [OSA_DIR_NAME])).untracked);
  const later = await changedAfterStop(repoDir, osaRunId, loose.filter((p) => !unknown.has(p)));
  if (later.length > 0) return refuse(`${later.slice(0, 5).join(", ")}${later.length > 5 ? ` and ${String(later.length - 5)} more` : ""} changed after the build had stopped, so ${later.length === 1 ? "that change" : "those changes"} may be yours, and going back would take ${later.length === 1 ? "it" : "them"} out of the project`);

  const commits = await commitsBetween(repoDir, join, head);
  const side = await keepOnSideBranch(input, head);
  if (side === null) return refuse("its commits could not be kept on a branch of their own");
  const kept = await resetHard(repoDir, join, { branch: joinedOn });
  const told = [
    `Phase ${String(input.phase)}: the build stopped after the ${killedReview ? "review" : "repair"} of the joined work had begun, so KStack went back to the joined work ${join.slice(0, 12)} and repeats the test run, ${killedReview ? "any" : "the"} repair and the review. The ${String(commits.length)} commit(s) of the earlier ${killedReview ? "attempt" : "repair"} are kept on the branch ${side}.`,
  ];
  if (kept !== null && loose.length > 0) told.push(keptNote(kept));
  return { kind: "restarted", branch: side, commits: commits.length, cutOff: killedReview ? "review" : "repair", told };
}
