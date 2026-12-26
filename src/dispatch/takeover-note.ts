// The takeover note a backup provider gets when it runs a turn that another provider failed (limit handover). It is built from git only: which
// provider stopped and why, the commits the failed attempt made since the rewind target, and the files it left changed. Never the failed agent's
// messages, reasoning, transcript or chat log (PRD 6.4). Commit subjects and file names are written by the agent, so they go through
// `neutralizeInstructions` before they reach a prompt.

import type { ProviderId } from "../domain/run.ts";
import { neutralizeInstructions } from "../osa/untrusted.ts";
import { OSA_DIR_NAME } from "../util/paths.ts";
import { changedPaths, commitSummaries, commitsBetween, isOsaPath, revParse, uncommittedPaths } from "../verify/git.ts";
import type { SpecFocus } from "./spec-focus.ts";

export const TAKEOVER_NOTE_MAX_CHARS = 2000;
export const TAKEOVER_SENTENCE = "Their work is still in the working tree. Check it before you keep it, then finish your own part.";
const MAX_COMMITS = 30;
const MAX_FILES = 100;
const ITEM_MAX_CHARS = 160;

/** What the failed attempt left in git, relative to the rewind target. Read before the rewind moves HEAD. */
export interface TakeoverFacts {
  /** Oldest first: the commits made since the rewind target. */
  readonly commits: readonly { readonly id: string; readonly subject: string }[];
  /** Sorted repository-relative paths that differ from the rewind target, committed or not. `.osa/` is never listed. */
  readonly files: readonly string[];
}

/** The commits and changed files of the working tree since `rewindTarget`, read from git. */
export async function takeoverFacts(repoDir: string, rewindTarget: string): Promise<TakeoverFacts> {
  const head = await revParse(repoDir, "HEAD");
  const commits = await commitSummaries(repoDir, await commitsBetween(repoDir, rewindTarget, head));
  const committed = head === rewindTarget ? [] : await changedPaths(repoDir, rewindTarget, head);
  const uncommitted = (await uncommittedPaths(repoDir, [OSA_DIR_NAME])).map((entry) => entry.path);
  const files = [...new Set([...committed, ...uncommitted])].filter((path) => !isOsaPath(path)).sort();
  return { commits, files };
}

/** One line of agent-written text, flattened, neutralised and capped. */
function clean(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const safe = neutralizeInstructions(flat, { grow: false }).text.replace(/\s+/g, " ").trim();
  return safe.length > ITEM_MAX_CHARS ? `${safe.slice(0, ITEM_MAX_CHARS - 1)}…` : safe;
}

/** The part a takeover note names (SW5 parts): its name and the worktree it is built in. */
export interface PartLabel {
  readonly name: string;
  readonly worktree: string;
  /** The part's letter and its declared files, when known: the builder prompt then says this worktree builds that part only. The note ignores them. */
  readonly letter?: string;
  readonly files?: readonly string[];
  /** The part's `After joining:` test files, for the builder prompt. The note ignores them. */
  readonly afterJoining?: readonly string[];
  /** `build.parallel.partSpecFocus`: the builder prompt also names the lines of the spec this part does not need (`src/dispatch/spec-focus.ts`). The note ignores it. */
  readonly specFocus?: SpecFocus;
}

const PART_LABEL_MAX_CHARS = 300;

/** One part-label value, flattened, neutralised and capped, so a long worktree path cannot push the note past its limit. */
function labelValue(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const safe = neutralizeInstructions(flat, { grow: false }).text.replace(/\s+/g, " ").trim();
  return safe.length > PART_LABEL_MAX_CHARS ? `${safe.slice(0, PART_LABEL_MAX_CHARS - 1)}…` : safe;
}

function leftOut(count: number, noun: string): string {
  return `(${String(count)} more ${noun}${count === 1 ? "" : "s"} left out of this note.)`;
}

/**
 * The note itself. Facts only: the provider, the failure kind, the commits and the file names. At most {@link TAKEOVER_NOTE_MAX_CHARS}
 * characters; when it would be longer, the file names are dropped first, then the commits, and the note says how many were left out. Pure.
 * With `partLabel` (SW5 parts) the note also names the part and its worktree, on the line after the notice. Absent, the note is unchanged.
 */
export function buildTakeoverNote(o: { readonly provider: ProviderId; readonly failureKind: string; readonly facts: TakeoverFacts; readonly partLabel?: PartLabel }): string {
  const commits = o.facts.commits.map((c) => `- ${clean(c.id)} ${clean(c.subject)}`);
  const files = o.facts.files.map((path) => `- ${clean(path)}`);
  const partLine =
    o.partLabel === undefined ? null : `This turn belongs to part ${labelValue(o.partLabel.name)} of the phase, which is built in its own worktree at ${labelValue(o.partLabel.worktree)}.`;
  const render = (shownCommits: number, shownFiles: number): string => {
    const lines = [`FALLBACK NOTICE: ${o.provider} stopped before it finished this turn (failure kind: ${o.failureKind}), so OSA ran the turn again on another provider.`];
    if (partLine !== null) lines.push(partLine);
    if (commits.length === 0 && files.length === 0) lines.push("The failed attempt left no changes.");
    if (commits.length > 0) {
      lines.push("Commits the failed attempt made (id and first line of the message):", ...commits.slice(0, shownCommits));
      if (shownCommits < commits.length) lines.push(leftOut(commits.length - shownCommits, "commit"));
    }
    if (files.length > 0) {
      lines.push("Files changed in the working tree:", ...files.slice(0, shownFiles));
      if (shownFiles < files.length) lines.push(leftOut(files.length - shownFiles, "file name"));
    }
    lines.push(TAKEOVER_SENTENCE);
    return lines.join("\n");
  };
  let shownCommits = Math.min(commits.length, MAX_COMMITS);
  let shownFiles = Math.min(files.length, MAX_FILES);
  let text = render(shownCommits, shownFiles);
  while (text.length > TAKEOVER_NOTE_MAX_CHARS && (shownFiles > 0 || shownCommits > 0)) {
    if (shownFiles > 0) shownFiles -= 1;
    else shownCommits -= 1;
    text = render(shownCommits, shownFiles);
  }
  return text;
}
