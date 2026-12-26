// What a redo is about to take away from the project is kept first (`resetHard` in ./git.ts). It is one commit under `refs/kstack/kept/`: its files are
// the project as it was, its first parent is the commit gone back to, so `git cherry-pick --no-commit` brings everything back and, unlike a restore,
// refuses to write over a change that is not committed. Its other parents hold the commits that were taken off, the staged versions where they differ
// from the files, and the exact bytes of files that git would write with other ones (line ends, filters).
//
// Not `git stash create`: the turn's own commit of leftovers usually holds the person's work by then, so there is nothing left to stash, and a stash
// leaves out files git does not know. Not the stash list: that is the person's. No ref is removed by KStack.

import { existsSync, lstatSync } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { NotResetError } from "../domain/errors.ts";
import { repositorySwitches, runProcess } from "../util/exec.ts";
import { withGitSettings } from "../util/git-switches.ts";
import { shellWord } from "../util/shell-word.ts";
import { commitSummaries, commitsBetween, copyIndex, gitPathsOf, hasUnmergedEntries, projectPrefix, revParse } from "./git.ts";

const GIT_TIMEOUT_MS = 120_000;
const KSTACK = { GIT_AUTHOR_NAME: "KStack", GIT_AUTHOR_EMAIL: "kstack@localhost", GIT_COMMITTER_NAME: "KStack", GIT_COMMITTER_EMAIL: "kstack@localhost" } as const;

/** While one of these is there, a reset would end what the person began, and lose how far they got. */
export const UNFINISHED = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"] as const;

export interface Kept {
  /** The folder the shown lines name. */
  readonly dir: string;
  readonly ref: string;
  /** The staged versions, or null when they are the same as the files or as the last commit. */
  readonly indexRef: string | null;
  /** The exact bytes of {@link otherEnds}, or null when there are none. */
  readonly exactRef: string | null;
  /** The files that the line brings back with other bytes than they had, from the top of the repository. */
  readonly otherEnds: readonly string[];
  /** True when the commit has more than one parent, so cherry-pick must be told which one counts. */
  readonly merge: boolean;
  /** The files that differ from what the project is put back to. */
  readonly files: readonly string[];
  /** The commits taken off, newest first, as `<id> <subject>`. */
  readonly commits: readonly string[];
}

const stop = (repoDir: string, why: string): NotResetError =>
  new NotResetError(`The last AI tool's work has to be done again, but ${why}. KStack stopped, and nothing was changed.`, { repoDir });

/**
 * Keeps what putting `repoDir` back on `target` would take away, and returns where it is; null when that is nothing. `also` are files that are written
 * over afterwards, whether git knows them or not. Throws {@link NotResetError}, with nothing changed, when it cannot be kept.
 */
export async function keepBeforeReset(repoDir: string, target: string, also: readonly string[] = [], lineDir: string = repoDir): Promise<Kept | null> {
  const markers = await gitPathsOf(repoDir, UNFINISHED);
  if (markers.some((path) => existsSync(path)) || (await hasUnmergedEntries(repoDir))) {
    throw stop(repoDir, "a merge, rebase, cherry-pick or revert in your project is not finished. Finish it, or stop it, and then carry the build on");
  }
  const switches = await repositorySwitches(repoDir);
  const scratch = await mkdtemp(join(tmpdir(), "osa-kept-index-"));
  // No hook of the project, however it is named, runs for what is only kept.
  const env = withGitSettings({ ...process.env, ...KSTACK, GIT_INDEX_FILE: join(scratch, "index") }, [
    ["core.hooksPath", devNull],
    ["core.safecrlf", "false"],
    // Or git would not look at the files at all.
    ["core.ignorestat", "false"],
    ...(typeof switches === "string" ? [] : switches.settings.filter(([name]) => name.startsWith("hook."))),
  ]);
  const git = async (args: readonly string[], stdin?: string, as: Readonly<Record<string, string>> = env): Promise<string> => {
    const r = await runProcess({ command: "git", args, cwd: repoDir, env: as, timeoutMs: GIT_TIMEOUT_MS, ...(stdin !== undefined ? { stdin } : {}) });
    if (r.exitCode !== 0) throw stop(repoDir, `KStack could not keep what is in your project now (git ${args.find((a) => !a.startsWith("-")) ?? ""}: ${r.stderr.trim().slice(0, 300)})`);
    return r.stdout;
  };
  const list = async (args: readonly string[], as?: Readonly<Record<string, string>>): Promise<string[]> => (await git(args, undefined, as)).split("\0").filter((p) => p !== "");
  const tree = async (): Promise<string> => (await git(["write-tree"])).trim();
  try {
    await copyIndex(repoDir, env["GIT_INDEX_FILE"] as string);
    // Without links: a reset leaves the folder of one where it is, unless the target has files there, and those are looked at as such.
    const trackedBefore = (await list(["ls-files", "-s", "-z", "--", "."])).filter((e) => !e.startsWith("160000 ")).map((e) => e.slice(e.indexOf("\t") + 1));
    // Files git would write anew although their content, as git stores it, may be the same.
    const touched = await list(["diff-files", "--name-only", "--relative", "-z", "--", "."]);
    // An edit of a file git was told not to look at: the reset, `git restore` in a folder and the copy written afterwards write over it, also where the
    // turn did not touch the file (assume-unchanged). A skip-worktree file is left alone unless one of them writes it.
    const flagged = await list(["ls-files", "-v", "-z", "--", "."]);
    const replaced = new Set(await list(["diff", "--cached", "--name-only", "--no-renames", "--relative", "-z", target, "--", "."]));
    const hidden: (readonly [flag: string, paths: readonly string[]])[] = [];
    for (const [tag, option] of [[/^[a-z]/, "--no-assume-unchanged"], [/^[Ss]/, "--no-skip-worktree"]] as const) {
      // A deleted assume-unchanged file would come back; a skip-worktree file that is not there is one the person does not check out.
      const written = (p: string): boolean => (replaced.has(p) || also.includes(p)) && lstatSync(join(repoDir, p), { throwIfNoEntry: false }) !== undefined;
      const paths = flagged.filter((e) => tag.test(e)).map((e) => e.slice(2)).filter((p) => option === "--no-assume-unchanged" || written(p));
      if (paths.length === 0) continue;
      await git(["update-index", option, "-z", "--stdin"], paths.map((p) => `${p}\0`).join(""));
      hidden.push([option.replace("--no-", "--"), paths]);
    }
    if (hidden.length > 0) {
      const all = hidden.flatMap(([, paths]) => paths);
      const edited = await list(["diff", "--name-only", "--relative", "-z", "--", ...all.map((p) => `:(literal)${p}`)]);
      if (edited.length > 0) throw stop(repoDir, `it would write over your changes in ${edited.join(", ")}, which git was told not to look at (\`git update-index --assume-unchanged\` or \`--skip-worktree\`). Copy them somewhere else and take them out of the file`);
      // git's note of when such a file was written may be old, and then the reset refuses although nothing was edited. It is brought up to date, and the
      // flag set again.
      const real: Record<string, string> = { ...env };
      delete real["GIT_INDEX_FILE"];
      for (const [flag, paths] of hidden) {
        const lines = paths.map((p) => `${p}\0`).join("");
        await git(["update-index", flag.replace("--", "--no-"), "-z", "--stdin"], lines, real);
        await git(["update-index", "-q", "--refresh"], undefined, real);
        await git(["update-index", flag, "-z", "--stdin"], lines, real);
      }
    }
    // In a folder of a larger repository only the folder is put back.
    if ((await projectPrefix(repoDir)) !== "") await git(["reset", "--quiet", target, "--", ":(top)", ":(exclude)."]);
    const staged = await tree();
    await git(["add", "-u", "--", "."]);
    // The files of the target, without its links.
    const targetFiles = (await list(["ls-tree", "-r", "-z", target, "--", "."])).filter((e) => !e.startsWith("160000 ")).map((e) => e.slice(e.indexOf("\t") + 1));
    const inTheWay = await untrackedInTheWay(repoDir, await list(["ls-tree", "-r", "-z", "--name-only", target, "--", "."]), new Set(await list(["ls-files", "-z", "--", "."])));
    // Also a folder git has noted as a link, which is not unknown to it.
    const folders: string[] = [];
    for (const path of targetFiles) if (await lstat(join(repoDir, path)).then((s) => s.isDirectory(), () => false)) folders.push(path);
    const repositories = await repositoriesUnder(repoDir, new Set([...inTheWay, ...folders]));
    if (repositories.length > 0) throw stop(repoDir, `a git repository of its own stands where a file has to go (${repositories.join(", ")}). Move it away`);
    for (const path of also) if (await lstat(join(repoDir, path)).then((s) => !s.isDirectory(), () => false)) inTheWay.add(path);
    if (inTheWay.size > 0) {
      const paths = [...inTheWay].map((p) => `${p}\0`).join("");
      await git(["--literal-pathspecs", "add", "-f", "--pathspec-from-file=-", "--pathspec-file-nul"], paths);
    }
    const files = await tree();
    const folder = await projectPrefix(repoDir);
    const prefix = folder === "" ? "" : `${folder}/`;
    // What checking out the kept files would write, beside what is there now.
    const written = new Set([...touched, ...also, ...hidden.flatMap(([, paths]) => paths), ...(await list(["diff", "--name-only", "--no-renames", "--relative", "-z", target, files, "--", "."]))]);
    if (inTheWay.size > 0) for (const p of await list(["--literal-pathspecs", "ls-files", "-z", "--", ...inTheWay])) written.add(p);
    const compared: (readonly [path: string, mode: string])[] = [];
    for (const entry of await list(["ls-files", "-s", "-z", "--", "."])) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      if (entry.startsWith("100") && written.has(path) && (await lstat(join(repoDir, path)).then((s) => s.isFile(), () => false))) compared.push([path, entry.slice(0, 6)]);
    }
    const out = join(scratch, "out");
    if (compared.length > 0) await git(["checkout-index", "-f", `--prefix=${out.replaceAll("\\", "/")}/`, "-z", "--stdin"], compared.map(([p]) => `${p}\0`).join(""));
    const differing: (readonly [path: string, mode: string])[] = [];
    for (const [path, mode] of compared) if (!(await readFile(join(repoDir, path))).equals(await readFile(join(out, prefix + path)))) differing.push([path, mode]);
    let exact: string | null = null;
    if (differing.length > 0) {
      const entries: string[] = [];
      for (let i = 0; i < differing.length; i += 50) {
        const some = differing.slice(i, i + 50);
        const ids = (await git(["hash-object", "-w", "--no-filters", "--", ...some.map(([p]) => p)])).trim().split("\n");
        entries.push(...some.map(([p, mode], n) => `${mode} ${(ids[n] as string).trim()}\t${prefix}${p}\0`));
      }
      await git(["update-index", "-z", "--index-info"], entries.join(""));
      exact = await tree();
    }
    const otherEnds = differing.map(([p]) => prefix + p).sort();
    // Asked of the disk and the kept files afresh, whatever was looked for above: only then may the note say that nothing is lost.
    const skipped = new Set((await list(["ls-files", "-v", "-z", "--", "."])).filter((e) => /^s/i.test(e)).map((e) => e.slice(2)));
    const lost = await notHeld(repoDir, {
      written: [...new Set([...targetFiles, ...also])].filter((p) => !skipped.has(p)),
      removed: trackedBefore.filter((p) => !skipped.has(p)),
      kept: new Set(await list(["ls-tree", "-r", "-z", "--name-only", files, "--", "."])),
      changed: async () => {
        const fresh = { ...env, GIT_INDEX_FILE: join(scratch, "check") };
        await git(["read-tree", files], undefined, fresh);
        await git(["update-index", "-q", "--refresh"], undefined, fresh);
        return list(["diff-files", "--name-only", "--relative", "--ignore-submodules=all", "-z", "--", "."], fresh);
      },
      anyCase: (await git(["config", "--type=bool", "--default=false", "--get", "core.ignorecase"])).trim() === "true",
    });
    if (lost.length > 0) throw stop(repoDir, `KStack cannot show that it kept everything it would take away (${lost.slice(0, 10).join(", ")}${lost.length > 10 ? ` and ${String(lost.length - 10)} more` : ""}). Move it away`);
    const head = await revParse(repoDir, "HEAD");
    const treeOf = async (rev: string): Promise<string> => (await git(["rev-parse", "--verify", `${rev}^{tree}`])).trim();
    const [before, last] = [await treeOf(target), await treeOf(head)];
    if (files === before && staged === before && exact === null && (head === target || last === before)) return null;
    const commit = async (of: string, parents: readonly string[], message: string): Promise<string> =>
      (await git(["commit-tree", of, ...parents.flatMap((p) => ["-p", p]), "-m", message])).trim();
    const index = staged !== files && staged !== last ? await commit(staged, [head], "KStack: the staged versions, kept before a turn was done again") : null;
    const bytes = exact === null ? null : await commit(exact, [head], "KStack: the exact bytes of files that git writes otherwise, kept before a turn was done again");
    const parents = [target, ...(head !== target ? [head] : []), ...(index !== null ? [index] : []), ...(bytes !== null ? [bytes] : [])];
    const parent = (of: string | null): string | null => (of === null ? null : `${ref}^${String(parents.indexOf(of) + 1)}`);
    const kept = await commit(files, parents, "KStack: the project as it was before a turn was done again");
    const ref = `refs/kstack/kept/${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}-${kept.slice(0, 10)}`;
    await git(["update-ref", ref, kept]);
    const changed = new Set([...otherEnds, ...(await list(["diff", "--name-only", "--no-renames", "-z", target, files])), ...(await list(["diff", "--name-only", "--no-renames", "-z", target, staged]))]);
    const taken = head === target ? [] : [...(await commitsBetween(repoDir, target, head))].reverse();
    const commits = (await commitSummaries(repoDir, taken.slice(0, 5))).map((c) => `${c.id} ${c.subject}`);
    if (taken.length > 5) commits.push(`${String(taken.length - 5)} more`);
    return { dir: lineDir, ref, indexRef: parent(index), exactRef: parent(bytes), otherEnds, merge: parents.length > 1, files: [...changed].sort(), commits };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Files git does not know, also ignored ones, that stand where a file of `target` will be written: the reset writes over them without a word. */
async function untrackedInTheWay(repoDir: string, target: readonly string[], tracked: ReadonlySet<string>): Promise<Set<string>> {
  const found = new Set<string>();
  for (const path of target) {
    if (tracked.has(path)) continue;
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join("/");
      const stats = await lstat(join(repoDir, at)).catch(() => null);
      if (stats === null) break;
      if (stats.isDirectory() && i < parts.length) continue;
      if (!stats.isDirectory() || (await readdir(join(repoDir, at))).length > 0) found.add(at);
      break;
    }
  }
  return found;
}

/** Folders at or under `paths` that hold a repository: a reset that puts a file there deletes it with its history. */
async function repositoriesUnder(repoDir: string, paths: Iterable<string>): Promise<string[]> {
  const found: string[] = [];
  const look = async (path: string): Promise<void> => {
    const entries = await readdir(join(repoDir, path), { withFileTypes: true });
    if (entries.some((e) => e.name === ".git")) found.push(path);
    else for (const e of entries) if (e.isDirectory()) await look(`${path}/${e.name}`);
  };
  for (const path of paths) if ((await lstat(join(repoDir, path))).isDirectory()) await look(path);
  return found;
}

/**
 * What the reset, and the writing of files after it, would take away from the disk and the kept files do not hold as it is there now. Whatever stands at
 * one of the `written` paths, or where one of its folders has to be, goes. Of the `removed` ones only a file goes: a folder put there stays.
 */
async function notHeld(
  repoDir: string,
  { written, removed, kept, changed, anyCase }: { readonly written: readonly string[]; readonly removed: readonly string[]; readonly kept: ReadonlySet<string>; readonly changed: () => Promise<readonly string[]>; readonly anyCase: boolean },
): Promise<string[]> {
  const fold = (p: string): string => (anyCase ? p.toLowerCase() : p);
  const held = new Set([...kept].map(fold));
  const other = new Set((await changed()).map(fold));
  const lost = new Set<string>();
  const look = async (path: string): Promise<void> => {
    if (!held.has(fold(path)) || other.has(fold(path))) lost.add(path);
  };
  const under = async (path: string): Promise<void> => {
    for (const e of await readdir(join(repoDir, path), { withFileTypes: true })) {
      // A repository's history is in no commit of this one.
      if (e.name === ".git") lost.add(`${path}/.git`);
      else if (e.isDirectory()) await under(`${path}/${e.name}`);
      else await look(`${path}/${e.name}`);
    }
  };
  const seen = new Set<string>();
  const target = new Set(written);
  for (const path of new Set([...written, ...removed])) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      const at = parts.slice(0, i).join("/");
      const stats = await lstat(join(repoDir, at)).catch(() => null);
      if (stats === null) break;
      if (stats.isDirectory() && i < parts.length) continue;
      const goes = target.has(path) || (i === parts.length && !stats.isDirectory());
      if (goes && !seen.has(at)) {
        seen.add(at);
        await (stats.isDirectory() ? under(at) : look(at));
      }
      break;
    }
  }
  return [...lost].sort();
}

/** What the person reads: what was taken away, where it is, and the line that brings it back. */
export function keptNote(kept: Kept): string {
  const git = `git -C ${shellWord(kept.dir)}`;
  const firstTen = (files: readonly string[]): string => `${files.slice(0, 10).join(", ")}${files.length > 10 ? ` and ${String(files.length - 10)} more` : ""}`;
  return [
    "A turn was done again, so KStack put the project back to how it was before that turn. Nothing it took away is lost.",
    ...(kept.files.length > 0 ? [`Files: ${firstTen(kept.files)}.`] : []),
    ...(kept.commits.length > 0 ? [`Commits taken off: ${kept.commits.join("; ")}.`] : []),
    `To bring it all back: \`${git} cherry-pick --no-commit ${kept.merge ? "-m 1 " : ""}${kept.ref}\`.`,
    "That brings back the AI tool's rejected work too, so look with `git status` before you commit. git refuses, and changes nothing, where a file has a change that is not committed.",
    "The turn that is done again usually writes the same files, so conflicts are likely: git then puts both versions into the file, between marks. A second such line over the same file may be refused or conflict too.",
    `To see one kept file as it was, without changing anything: \`${git} show ${shellWord(`${kept.ref}:<file>`)}\`, with the file's path as listed here.`,
    ...(kept.exactRef !== null
      ? [`These may come back with other line ends than they had (or otherwise changed by a git filter): ${firstTen(kept.otherEnds)}. Their exact bytes: \`${git} cat-file blob ${shellWord(`${kept.exactRef}:<file>`)}\`, sent into a file with \`>\` (in PowerShell before 7.4, run it with \`cmd /c\`).`]
      : []),
    ...(kept.indexRef !== null ? [`Some staged versions differ from the files: \`${git} show ${shellWord(`${kept.indexRef}:<file>`)}\` shows a staged one.`] : []),
  ].join(" ");
}
