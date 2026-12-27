// Texts of the shared run functions, made fit for a chat. They are written for a terminal or for an AI tool that calls MCP tools, and also say which tool or
// command comes next. In a chat the person acts by replying, so those sentences are left out, and the step that works here is named instead.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readWorktreeRegistry } from "../dispatch/worktree-registry.ts";
import { runProcess } from "../util/exec.ts";
import { projectPrefix } from "../verify/git.ts";
import { codeBlock } from "./quote.ts";
import { NOT_IN_QUOTES, shellWord } from "../util/shell-word.ts";
import { UNFINISHED } from "../verify/kept.ts";

export { shellWord };

/** What exists only for an MCP client or in a terminal. */
const NOT_HERE = /\bosa_(?:plan|spec|build|cancel|status)\b|\b(?:harnessify|osa) (?:acp|cancel|doctor|resume|run|status|stop|watch)\b|\baccept_[a-z_]+\b|\bsession_id\b/;
/** KStack's sentence that quotes a plan's reason. A command named inside the quotes is the plan's word, not advice to the person, so the sentence stays whole. */
const QUOTES_THE_PLAN = /^Phase \d+ is built one part after the other, .*: ".*"\.$/;
const sentencesFor = (line: string): string => (QUOTES_THE_PLAN.test(line) ? line : line.split(/(?<=[.;:!?])\s+/).filter((part) => !NOT_HERE.test(part)).join(" "));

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
async function commitsInTheWay(repoDir: string, runId: string, why: string): Promise<{ readonly what: string; readonly off: readonly TakeOff[]; readonly bringBack?: true } | null> {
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
  const [, tip = "", base] = /The main repository is at ([0-9a-f]{40,64}), not the base ([0-9a-f]{40,64})\. Commits were made there/.exec(why) ?? [];
  if (base !== undefined) return { what: "commits were made in your project while the builders worked, and KStack does not put the builders' work together on top of them. Nothing is lost, but they must be taken off for as long as the build runs.", off: [{ dir: repoDir, name: tip.slice(0, 8), target: base }], bringBack: true };
  if (merge !== undefined) return { what: "there are commits on top of the point the last reviewer has to check. For the review to be done again they must be taken off first.", off: [{ dir: repoDir, name: merge.slice(0, 8), target: merge }] };
  return null;
}

/** A branch as people write it: without quotes when it needs none. */
const ref = (name: string): string => (/^[\w./:=-]+$/.test(name) ? name : shellWord(name));
/** Windows' two shells share no way to quote such a name. */
const WHICH_SHELL = (words: readonly string[]): string => (process.platform === "win32" && words.some((w) => NOT_IN_QUOTES.test(w)) ? " (in PowerShell, not in the Command Prompt)" : "");

/** What git says, or null when it refuses. */
async function askGit(dir: string, ...args: string[]): Promise<string | null> {
  const r = await runProcess({ command: "git", args, cwd: dir, timeoutMs: 60_000 });
  return r.exitCode === 0 ? r.stdout.trim() : null;
}

/** The branch that keeps the commits: `kept-<first commit>-<the branch they were on>`. The last part tells where to go back to when only half of the lines worked. */
const KEPT = /^kept-[0-9a-f]{7,8}(?:\.\d+)?-(.+)$/;
/** The other end of a `git push` into the same folder, with git's own defaults, which a person may have changed. */
const RECEIVE = '--receive-pack="git -c receive.denyCurrentBranch=refuse -c receive.denyNonFastForwards=false receive-pack"';

/**
 * The lines that take the commits from `target` on off the branch, or what the person has to do first when no line is safe.
 *
 * No line forces anything, so none can lose work, in whatever order and however often they are run. The commits get a name and stay checked out under it, so a
 * commit made meanwhile stays on that branch. The old branch moves back only if it still is where it was, and only once the folder has left it: `git push` into
 * the folder itself refuses a branch that is checked out, whatever the person's own settings say. The last line is a plain change of branch: git keeps what is
 * not committed, staged or not, and refuses when a file is in the way; `--no-overwrite-ignore` makes that hold for files it ignores. Without a branch nothing
 * makes git refuse the last line when it is run first, so the chat says that the order matters.
 */
async function takeOffLines(t: TakeOff): Promise<readonly string[] | string> {
  const dir = shellWord(t.dir);
  const git = (command: string): string => `git -C ${dir} ${command}`;
  const back = (where: string): string => git(`checkout --no-overwrite-ignore ${where}`);
  const at = (rev: string): Promise<string | null> => askGit(t.dir, "rev-parse", "--verify", "--quiet", "--short=12", `${rev}^{commit}`);
  const [target, tip, branch] = [await at(t.target), await at("HEAD"), await askGit(t.dir, "symbolic-ref", "--quiet", "--short", "HEAD")];
  if (target === null || tip === null) return `git cannot find these commits in ${dir} any more.`;
  for (const name of UNFINISHED) {
    const path = await askGit(t.dir, "rev-parse", "--git-path", name);
    if (path !== null && existsSync(resolve(t.dir, path))) return `a merge or rebase of yours is not finished in ${dir}. Finish it, or stop it, and commit or copy what you want to keep.`;
  }
  const from = KEPT.exec(branch ?? "")?.[1];
  if (from !== undefined && (await at(`refs/heads/${from}`)) === target) return [git("status"), back(`${ref(from)} --`)];
  let name = `kept-${t.name}`;
  const kept = (): string => (branch === null ? name : `${name}-${branch}`);
  for (let i = 2; (await at(`refs/heads/${kept()}`)) !== null; i++) name = `kept-${t.name}.${String(i)}`;
  return [
    git("status"),
    git(`checkout -b ${ref(kept())}`),
    ...(branch === null ? [back(`--detach ${target}`)] : [git(`push --no-verify ${RECEIVE} ${ref(`--force-with-lease=refs/heads/${branch}:${tip}`)} . ${ref(`${target}:refs/heads/${branch}`)}`), back(`${ref(branch)} --`)]),
  ];
}

/**
 * Everything that keeps the builders' work out of the project, and nothing of KStack's own: the project's folder, as in src/verify/git.ts. In a subfolder of a
 * repository the files beside it are not in the way and stay as they are. `os[a]` because git refuses a line that names an ignored folder.
 */
const STASH_PATHS = '"." ":(exclude,glob)**/.os[a]/**"';

/** Whether the merge that is open in the project is KStack's own: of nothing but the tips of this run's builders. */
async function isOwnMerge(repoDir: string, runId: string): Promise<boolean> {
  const registry = await readWorktreeRegistry(repoDir, runId).catch(() => null);
  const tips = await Promise.all((registry?.entries ?? []).map((e) => askGit(repoDir, "rev-parse", "--verify", "--quiet", `refs/heads/${e.branch}`)));
  const path = await askGit(repoDir, "rev-parse", "--git-path", "MERGE_HEAD");
  const merged = path === null ? "" : await readFile(resolve(repoDir, path), "utf8").catch(() => "");
  return merged !== "" && merged.trim().split(/\s+/).every((commit) => tips.includes(commit));
}

/** One line for every branch that holds commits taken off for this run: the ones from an earlier stop, and the one the lines shown now will make. */
async function bringBackLines(off: readonly TakeOff[], lines: readonly string[]): Promise<readonly string[]> {
  const out: string[] = [];
  for (const t of off) {
    const branch = await askGit(t.dir, "symbolic-ref", "--quiet", "--short", "HEAD");
    const on = branch === null ? null : (KEPT.exec(branch)?.[1] ?? branch);
    const earlier = on === null ? null : await askGit(t.dir, "for-each-ref", "--sort=creatordate", "--format=%(refname:short)", `--contains=${t.target}`, "--no-merged=HEAD", "refs/heads/");
    for (const name of (earlier ?? "").split("\n")) if (KEPT.exec(name)?.[1] === on) out.push(`git -C ${shellWord(t.dir)} merge --no-edit ${ref(name)}`);
  }
  const next = lines.find((l) => l.includes(" checkout -b "))?.replace(" checkout -b ", " merge --no-edit ");
  return next === undefined || out.includes(next) ? out : [...out, next];
}

/** The step that works when a plain `continue` would be refused again, or null when nothing of the kind stands in the way. */
export async function wayOutOf(repoDir: string, runId: string, why: string): Promise<string | null> {
  if (/combined review of phase \d+ passed in an earlier attempt/.test(why)) return "The work of this phase is built, tested and reviewed, and it is in the project; only its last steps are missing. KStack goes on by itself when nothing changed since the review. Put back what is named above, then write `continue`. For anything else, start your message with `new:`.";
  const git = `git -C ${shellWord(repoDir)} stash`;
  const shell = WHICH_SHELL([repoDir]);
  if (/The main repository has [^\n]*? outside \.osa\. Nothing was merged/.test(why)) {
    // Of the whole repository: one such file anywhere makes git refuse.
    const soon = await askGit(repoDir, "diff", "--name-only", "--diff-filter=A");
    const inSubfolder = (await projectPrefix(repoDir)) !== "";
    return [
      "**The builders' work cannot be put together yet:** your project has changes that are not committed, and KStack does not mix them with its own.",
      ...(soon !== null && soon !== "" ? ["You marked a new file with `git add -N`, and git cannot put that aside. Run `git add` for it first."] : []),
      `To put them aside, run this in a terminal${shell}:\n${codeBlock(`${git} push --include-untracked -- ${STASH_PATHS}`)}`,
      `Then reply \`continue\`. When the build has finished, this brings them back:\n${codeBlock(`${git} pop --index`)}`,
      "If git cannot bring them back because the build changed the same files, it keeps them put aside: run the last line without `--index` then, and git marks the places to decide. If it says that a file already exists, the build made a file you had too: everything else is back, and `git show \"stash@{0}^3:<the file>\"` shows yours. If a merge or rebase of yours is not finished, finish it first: git cannot put that aside.",
      ...(inSubfolder ? ["Your project is a folder of a larger repository: changes in the folders beside it are not in the way and stay where they are. If some of them are staged, git may answer the last line with \"conflicts in index\": run it without `--index` then."] : []),
    ].join("\n\n");
  }
  if (/A merge is already in progress in the main repository|a merge is in progress; (?:finish it|if it is your own)/.test(why)) {
    if (!(await isOwnMerge(repoDir, runId))) return "A merge of yours is not finished in your project. Finish it, or stop it, and commit or copy what you want to keep. Then reply `continue`.";
    return [
      "**`continue` alone cannot go on yet:** KStack was cut off while it put the builders' work together, and its merge is still open in your project. The builders' work itself is safe on their own branches.",
      `This line puts the open merge aside, with every change you made to files git knows${shell}:\n${codeBlock(`${git} push`)}`,
      `Then reply \`continue\`. When the build has finished, this brings your own changes back, if there were any:\n${codeBlock(`${git} pop`)}`,
      "If you had staged one version of a file and then went on editing it, try the last line with `--index` at its end first: only that brings both versions back.",
    ].join("\n\n");
  }
  const found = await commitsInTheWay(repoDir, runId, why);
  if (found === null) return null;
  const lines = await Promise.all(found.off.map(takeOffLines));
  const first = lines.find((l) => typeof l === "string");
  if (first !== undefined) return `**\`continue\` alone cannot go on yet:** ${found.what}\n\n**No line KStack could show you would be safe now:** ${first as string} Then reply \`continue\`, and KStack looks again.`;
  const where = WHICH_SHELL(found.off.map((t) => t.dir));
  // Only lines without a branch end with a plain commit to go to.
  const loose = lines.flat().some((l) => l.includes(" --detach "));
  const back = found.bringBack === true ? await bringBackLines(found.off, lines.flat()) : [];
  return [
    `**\`continue\` alone cannot go on yet:** ${found.what}`,
    `To see them, run this in a terminal${where}:\n${codeBlock(found.off.map((t) => `git -C ${shellWord(t.dir)} log --stat ${t.target}..HEAD`).join("\n"))}`,
    `To take them off, run these lines one by one. They show your own changes, keep the commits on a branch of their own, and go back to the point before them.${loose ? " **Keep to the order:** you are on no branch, and only the second line gives your commits a name." : ""}\n${codeBlock(lines.flat().join("\n"))}`,
    "Then reply `continue`. Changes of your own that are not committed stay. If git says that files would be overwritten, it has not touched them: copy the files it names somewhere else, undo your changes in them (delete a file git calls untracked), and run the last line again. A commit you make in between stays on the `kept-...` branch.",
    ...(back.length > 0 ? [`When the build has finished, ${back.length === 1 ? "this brings" : "these lines bring"} your commits back:\n${codeBlock(back.join("\n"))}`] : []),
  ].join("\n\n");
}
