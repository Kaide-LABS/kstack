// Texts of the shared run functions, made fit for a chat. They are written for a terminal or for an AI tool that calls MCP tools, and also say which tool or
// command comes next. In a chat the person acts by replying, so those sentences are left out, and the step that works here is named instead.

import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { codeBlock } from "./quote.ts";

/** What exists only for an MCP client or in a terminal. */
const NOT_HERE = /\bosa_(?:plan|spec|build|cancel|status)\b|\b(?:harnessify|osa) (?:acp|cancel|doctor|resume|run|status|stop|watch)\b|\baccept_[a-z_]+\b|\bsession_id\b/;
const sentencesFor = (line: string): string => line.split(/(?<=[.;:!?])\s+/).filter((part) => !NOT_HERE.test(part)).join(" ");

/**
 * Leaves out the sentences that name a tool or command. Only for sentences KStack wrote: never for the summary a person approves (see gateMessage in
 * session.ts). A list line holds an assumption or a reason, so it is always kept whole. Pure.
 */
export function forChat(message: string): string {
  const all = message.split("\n");
  const kept = all.map((line) => (/^\s*- /.test(line) ? line : sentencesFor(line)));
  return kept.filter((line, i) => line !== "" || all[i] === "").join("\n").trim();
}

/**
 * The report a terminal prints at the end of a run, without its commands: the name of the command in the first line, the line that names the next one, and
 * such sentences in the problems and warnings. The rest, and the list of commits a refusal gives, stays as it is. Pure.
 */
export function endOfRun(report: string): string {
  let own = false;
  return report.split("\n").flatMap((line, i) => {
    if (i === 0) return [line.replace(/^harnessify run -- /, "")];
    if (line.startsWith("Next: ")) return [];
    own ||= line === "Warnings:" || line === "Problems:";
    if (!NOT_HERE.test(line) || !(own || line.startsWith("First problem: ")) || /^\s*- [0-9a-f]{7,64} /.test(line)) return [line];
    const [, mark = "", text = ""] = /^(\s*- |First problem: )?([\s\S]*)$/.exec(line) as RegExpExecArray;
    const left = sentencesFor(text);
    return left === "" ? [] : [`${mark}${left}`];
  }).join("\n");
}

/** `target` is where the branch goes back to; `dir` the folder that has it. */
interface TakeOff {
  readonly dir: string;
  /** Tells the branches that keep the commits apart. */
  readonly name: string;
  readonly target: string;
}

/** Which commits stand in the way of carrying a run on, from the refusals of build-resume.ts, turn-resume-parts.ts and parallel-phase.ts. */
async function commitsInTheWay(repoDir: string, runId: string, why: string): Promise<{ readonly what: string; readonly off: readonly TakeOff[] } | null> {
  const own = /commit\(s\) on the branch since it started cannot be shown to be its own work[\s\S]*?\n- ([0-9a-f]{7,64}) /.exec(why)?.[1];
  if (own !== undefined) return { what: "an AI tool was cut off after it had saved work that KStack had not noted yet. That turn has to be done again, so its commits must be taken off first.", off: [{ dir: repoDir, name: own.slice(0, 8), target: `${own}~1` }] };
  const parts = [...why.matchAll(/Part (p\d+-[a-e]) of phase \d+ cannot be carried on: [^\n]*?; the first of them is ([0-9a-f]{40,64})/g)];
  if (parts.length > 0) {
    const registry = await readWorktreeRegistry(repoDir, runId).catch(() => null);
    const off = parts.flatMap(([, name, first]) => {
      const dir = registry?.entries.find((e) => e.part === name)?.path;
      return dir === undefined ? [] : [{ dir, name: (first as string).slice(0, 8), target: `${first as string}~1` }];
    });
    if (off.length === parts.length) return { what: "a builder was cut off after it had saved work that KStack had not noted yet. That turn has to be done again, so its commits must be taken off first, in the builder's own folder.", off };
  }
  const merge = /combined-review attempt of phase \d+ committed: main is at [0-9a-f]{40,64}, not the merge ([0-9a-f]{40,64})/.exec(why)?.[1] ?? /only step 14's handoff commit\(s\) sit on top of the merge ([0-9a-f]{40,64})/.exec(why)?.[1];
  if (merge !== undefined) return { what: "there are commits on top of the point the last reviewer has to check. For the review to be done again they must be taken off first.", off: [{ dir: repoDir, name: merge.slice(0, 8), target: merge }] };
  return null;
}

/**
 * The step that works when a plain `continue` would be refused again, or null when nothing of the kind stands in the way. `git reset --keep` changes nothing
 * when it would touch a file with changes that are not committed.
 */
export async function wayOutOf(repoDir: string, runId: string, why: string): Promise<string | null> {
  if (/combined review of phase \d+ passed in an earlier attempt/.test(why)) return "The work of this phase is built, tested and reviewed, and it is in the project; only its summary is missing. `continue` cannot go on from here. For anything more, start your message with `new:`.";
  if (/The main repository has [^\n]*? outside \.osa\. Nothing was merged/.test(why)) {
    return [
      "**The builders' work cannot be put together yet:** your project has changes that are not committed, and KStack does not mix them with its own.",
      `To put them aside, run this in a terminal:\n${codeBlock(`git -C "${repoDir}" stash push --include-untracked -- . ":(exclude).osa"`)}`,
      `Then reply \`continue\`. When the build has finished, this brings them back:\n${codeBlock(`git -C "${repoDir}" stash pop`)}`,
    ].join("\n\n");
  }
  const found = await commitsInTheWay(repoDir, runId, why);
  if (found === null) return null;
  const git = (t: TakeOff, command: string): string => `git -C "${t.dir}" ${command}`;
  return [
    `**\`continue\` alone cannot go on yet:** ${found.what}`,
    `To see them, run this in a terminal:\n${codeBlock(found.off.map((t) => git(t, `log --stat ${t.target}..HEAD`)).join("\n"))}`,
    `To take them off, run these lines one by one. They show your own changes, keep the commits on a branch of their own, and take them off this one:\n${codeBlock(found.off.map((t) => [git(t, "status"), git(t, `branch kept-${t.name}`), git(t, `reset --keep ${t.target}`)].join("\n")).join("\n"))}`,
    "Then reply `continue`. Changes of your own that are not committed stay. If one is in a file these commits changed too, git says so and does nothing: keep a copy of your version somewhere else, undo your change in that file, and run the lines again (that the branch is there already does not matter).",
  ].join("\n\n");
}
