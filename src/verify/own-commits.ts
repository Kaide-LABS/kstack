// A durable list of the commits OSA made itself outside any build turn: `.osa/own-commits.jsonl`, one line per commit.
//
// `commitPaths` (`./git.ts`) is the one place OSA commits its own bookkeeping (the closing hand-over of a phase, the run summary, the project memory,
// research and spec artifacts). A stalled build is still wrapped up that way after the turn stopped, so HEAD is past the commit the ledger recorded
// for the stop. A resume (`src/dispatch/cut-off-work.ts`) must not mistake those for commits made by someone else, and it cannot tell them by their
// message, which anyone can write. It reads this list instead, which only OSA's own commit function appends to. Recording is best effort: a commit
// that could not be recorded is simply not recognised later, which makes a resume ask a person rather than count it.

import { readFile } from "node:fs/promises";
import { appendLine } from "../util/durable-write.ts";
import { osaDir } from "../util/paths.ts";

/** Where the list lives for `repoDir`. */
export function ownCommitsPath(repoDir: string): string {
  return `${osaDir(repoDir)}/own-commits.jsonl`;
}

/** Appends `oid` to the list. Never throws. */
export async function recordOwnCommit(repoDir: string, oid: string): Promise<void> {
  try {
    await appendLine(ownCommitsPath(repoDir), JSON.stringify({ oid, at: new Date().toISOString() }));
  } catch {
    // see the header: an unrecorded commit is asked about, never silently counted
  }
}

/** The commit ids on the list. A missing file, or a damaged line, contributes nothing. */
export async function readOwnCommits(repoDir: string): Promise<ReadonlySet<string>> {
  let text: string;
  try {
    text = await readFile(ownCommitsPath(repoDir), "utf8");
  } catch {
    return new Set();
  }
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const oid = (JSON.parse(line) as { oid?: unknown }).oid;
      if (typeof oid === "string" && /^[0-9a-f]{40,64}$/.test(oid)) out.add(oid);
    } catch {
      // skip a damaged line
    }
  }
  return out;
}
