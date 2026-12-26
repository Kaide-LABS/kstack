// A project in a subfolder of a larger repository: every name the project uses (the plan, the records, the parts' files) counts from its own folder,
// while `git diff` and `<commit>:<path>` count from the top of the repository.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createSandbox } from "../agents/application.ts";
import { commitCombine } from "../dispatch/combine-record.ts";
import { codeTurnFor, type HandoverFacts } from "../dispatch/handover.ts";
import { abortMerge, combineParts, mergeBranches } from "../dispatch/parts-combine.ts";
import { restoreResumeSnapshot, takeResumeSnapshot } from "../dispatch/resume-snapshot.ts";
import { setAsideScratchFiles } from "../dispatch/scratch-guard.ts";
import { takeoverFacts } from "../dispatch/takeover-note.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { skipHandoffCommits } from "../osa/parallel-phase.ts";
import { checkResumeSafety } from "../osa/resume-safety.ts";
import { suitePassesAtHead } from "../premortem/premortem.ts";
import { afterApproval } from "../util/exec.ts";
import {
  blobContentAt, blobOidAt, changedPaths, changedPathsNoRenames, commitEmpty, commitPaths, outsideChanges, outsideState, projectPrefix, repositoryTop, resetHard, resetSoft, revParse, stageAllAndCommit,
  uncommittedPaths, workingTreeChanges,
} from "./git.ts";
import { repositoryHasSubmodules } from "./worktree.ts";
import { BUILD_MARK } from "../util/git-switches.ts";

// Every commit here stands for one of a build, so git marks it as such; what KStack does with a person's is in git.test.ts and src/acp/meanwhile.test.ts.
Object.assign(process.env, BUILD_MARK);

const PROJECT = "mein prøjekt/app 数";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** A repository with `plan.md` both at its top and in the project's folder, with different text. */
async function subfolder(t: TestContext): Promise<{ readonly top: string; readonly dir: string; readonly start: string }> {
  const top = await tempGitRepo();
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const dir = join(top, PROJECT);
  await mkdir(dir, { recursive: true });
  await writeFile(join(top, "plan.md"), "the other plan\n");
  await writeFile(join(dir, "plan.md"), "the project's plan\n");
  await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { test: `node -e "console.log('# pass 1'); process.exit(require('node:fs').existsSync('plan.md') ? 0 : 1)"` } }));
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "start");
  return { top, dir, start: await revParse(dir, "HEAD") };
}

test("a file at a commit is looked up from the project's folder, not from the top of the repository", async (t) => {
  const { top, dir, start } = await subfolder(t);
  assert.equal(await blobContentAt(dir, start, "plan.md"), "the project's plan\n");
  assert.equal(await blobContentAt(top, start, "plan.md"), "the other plan\n");
  assert.equal(await blobOidAt(dir, start, "plan.md"), git(top, "rev-parse", `HEAD:${PROJECT}/plan.md`));
  assert.equal(await blobContentAt(dir, start, "README.md"), null, "a file that only the top has is not the project's");
});

test("changed files are named from the project's folder, and one outside it starts with ../, which can be looked up too", async (t) => {
  const { top, dir, start } = await subfolder(t);
  await mkdir(join(dir, "données"));
  await writeFile(join(dir, "données", "été 1.txt"), "x\n");
  await writeFile(join(top, "plan.md"), "changed\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "work");
  const head = await revParse(dir, "HEAD");
  const expected = ["../../plan.md", "données/été 1.txt"];
  assert.deepEqual([...(await changedPaths(dir, start, head))].sort(), expected);
  assert.deepEqual([...(await changedPathsNoRenames(dir, start, head))].sort(), expected);
  assert.equal(await blobOidAt(dir, head, "../../plan.md"), git(top, "rev-parse", "HEAD:plan.md"));
  await writeFile(join(dir, "loose.txt"), "x\n");
  assert.deepEqual((await takeoverFacts(dir, start)).files, [...expected, "loose.txt"].sort());
});

test("uncommitted work in a subfolder is kept and put back, and what is beside it is not touched at all", async (t) => {
  const { top, dir, start } = await subfolder(t);
  await writeFile(join(dir, "neu ä.txt"), "mine\n");
  await writeFile(join(top, "plan.md"), "edited\n");
  const snapshot = await takeResumeSnapshot(dir, "run", 0);
  assert.ok(snapshot !== null);
  assert.deepEqual(snapshot.paths.map((p) => p.path), ["neu ä.txt"]);
  await resetHard(dir, start);
  await rm(join(dir, "neu ä.txt"), { force: true });
  await restoreResumeSnapshot(dir, snapshot);
  assert.equal(await readFile(join(dir, "neu ä.txt"), "utf8"), "mine\n");
  assert.equal(await readFile(join(top, "plan.md"), "utf8"), "edited\n");
});

test("a reviewer's throwaway file is set aside in the project, and one outside the project is left alone", async (t) => {
  const { top, dir, start } = await subfolder(t);
  await writeFile(join(dir, "scratch.mjs"), "1;\n");
  await writeFile(join(top, "scratch.mjs"), "1;\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "scratch");
  assert.deepEqual(await setAsideScratchFiles(dir, "run", { sinceCommit: start }), { moved: ["scratch.mjs"], failed: [] });
  assert.equal(existsSync(join(top, "scratch.mjs")), true);
});

test("a part that changes a file outside the project is not merged, and the reason names the file", async (t) => {
  const { top, dir, start } = await subfolder(t);
  const tree = join(top, "..", `${top.split(/[\\/]/).pop() ?? ""}-part`);
  t.after(() => rm(tree, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  git(top, "worktree", "add", "-q", "-b", "part-a", tree, start);
  await writeFile(join(tree, PROJECT, "a.txt"), "a\n");
  await writeFile(join(tree, "plan.md"), "changed by the part\n");
  git(tree, "add", "-A");
  git(tree, "commit", "-q", "-m", "part");
  const result = await combineParts({ repoDir: dir, baseSha: start, parts: [{ letter: "A", branch: "part-a", worktreePath: join(tree, PROJECT), declaredFiles: ["a.txt"] }] });
  assert.equal(result.ok, false);
  assert.match(JSON.stringify(result), /changed \.\.\/\.\.\/plan\.md, which is not among its declared files/);
});

test("the disposable copy for the application check and for the test script is the project's folder in a clone of the whole repository", { timeout: 60_000 }, async (t) => {
  const { dir } = await subfolder(t);
  const box = await afterApproval(() => createSandbox(dir));
  t.after(() => box.cleanup());
  // Git for Windows checks a clone out with CRLF by default.
  assert.equal((await readFile(join(box.dir, "plan.md"), "utf8")).replace("\r\n", "\n"), "the project's plan\n");
  assert.equal(await afterApproval(() => suitePassesAtHead(dir)), "passed");
});

/** A person's work in another folder of the repository, in every state: changed, staged, staged and changed again, deleted, renamed in the index, never added. */
async function personsWork(top: string): Promise<{ readonly start: string; look(): Promise<Record<string, unknown>> }> {
  const other = join(top, "other ü");
  await mkdir(other);
  for (const name of ["changed", "staged", "both", "deleted", "unstaged-delete"]) await writeFile(join(other, name), "committed\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "the person's files");
  await writeFile(join(other, "changed"), "a day of work\n");
  await writeFile(join(other, "staged"), "staged\n");
  await writeFile(join(other, "both"), "staged first\n");
  git(top, "add", "--", "other ü/staged", "other ü/both");
  await writeFile(join(other, "both"), "then changed\n");
  git(top, "rm", "-q", "--", "other ü/deleted");
  await rm(join(other, "unstaged-delete"));
  await writeFile(join(other, "new and staged"), "new\n");
  git(top, "add", "--", "other ü/new and staged");
  await writeFile(join(other, "private"), "never added\n");
  const start = git(top, "rev-parse", "HEAD");
  const look = async (): Promise<Record<string, unknown>> => ({
    index: git(top, "ls-files", "-s", "--", "other ü"),
    status: git(top, "-c", "core.quotepath=false", "status", "--porcelain", "--", "other ü"),
    committed: git(top, "log", "--format=", "--name-only", `${start}..HEAD`, "--", "other ü"),
    files: Object.fromEntries(await Promise.all(["changed", "staged", "both", "new and staged", "private"].map(async (n) => [n, await readFile(join(other, n), "utf8")] as const))),
  });
  return { start, look };
}

test("what a person has changed, staged, deleted and never added beside the project is not committed, unstaged or put back by any commit or reset", async (t) => {
  const { top, dir } = await subfolder(t);
  const mine = await personsWork(top);
  const before = await mine.look();
  const same = async (what: string): Promise<void> => assert.deepEqual(await mine.look(), before, what);

  assert.equal((await workingTreeChanges(dir)).hasAny, false, "the person's files are not the project's changes");
  assert.deepEqual(await uncommittedPaths(dir), []);

  await writeFile(join(dir, "neu ä.txt"), "the turn's\n");
  await rm(join(dir, "package.json"));
  await stageAllAndCommit(dir, "a turn");
  assert.deepEqual([...(await changedPathsNoRenames(dir, mine.start, "HEAD"))].sort(), ["neu ä.txt", "package.json"]);
  assert.equal((await workingTreeChanges(dir)).hasAny, false);
  await same("the commit of what a turn left");

  await commitEmpty(dir, "nothing to do");
  assert.equal(git(top, "show", "--format=", "--name-only", "HEAD"), "");
  await same("the empty commit");

  await writeFile(join(dir, "note.md"), "KStack's own\n");
  await commitPaths(dir, "own", ["note.md"]);
  await same("the commit of KStack's own files");

  await writeFile(join(dir, "plan.md"), "edited, not committed\n");
  await writeFile(join(dir, "staged.txt"), "staged, not committed\n");
  git(dir, "add", "staged.txt");
  await resetHard(dir, mine.start);
  assert.equal(await revParse(dir, "HEAD"), mine.start);
  assert.equal((await workingTreeChanges(dir, [".osa"])).hasAny, false, "the project is as it was at the start");
  assert.equal((await readFile(join(dir, "plan.md"), "utf8")).replace("\r\n", "\n"), "the project's plan\n"); // Git for Windows writes CRLF by default
  await same("the reset after a rejected turn");
});

test("a commit a builder made of files beside the project is named; when its turn is thrown away the content stays", async (t) => {
  const { top, dir } = await subfolder(t);
  const mine = await personsWork(top);
  const before = await outsideState(dir);
  assert.deepEqual(await outsideChanges(dir, before), { files: [], committed: [] });

  await writeFile(join(top, "beside.txt"), "by the builder\n");
  assert.deepEqual(await outsideChanges(dir, before), { files: ["../../beside.txt"], committed: [] });
  git(top, "add", "beside.txt");
  assert.deepEqual(await outsideChanges(dir, before), { files: ["../../beside.txt"], committed: [] }, "also when it only staged it");

  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "a builder that commits everything");
  const seen = await outsideChanges(dir, before);
  assert.ok(seen.committed.includes("../../other ü/private") && seen.committed.includes("../../beside.txt"), JSON.stringify(seen));
  assert.deepEqual(seen.files, []);

  await resetHard(dir, mine.start);
  assert.equal(await readFile(join(top, "other ü", "private"), "utf8"), "never added\n");
  assert.equal(await readFile(join(top, "other ü", "changed"), "utf8"), "a day of work\n");
  assert.equal(await readFile(join(top, "beside.txt"), "utf8"), "by the builder\n");
  await resetSoft(dir, mine.start);
  await writeFile(join(dir, "x.txt"), "x\n");
  await stageAllAndCommit(dir, "the next turn");
  assert.deepEqual([...(await changedPaths(dir, mine.start, "HEAD"))], ["x.txt"], "and the next commit does not take it in");
  assert.equal(await outsideState(top), null, "at the top of a repository nothing is outside");
});

/** Two parts in worktrees of their own, each with one commit: `files` says what each writes in the project's folder. */
async function twoParts(t: TestContext, top: string, base: string, files: readonly [string, string]) {
  const root = await mkdtemp(join(tmpdir(), "ks-parts-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return files.map((file, i) => {
    const branch = `part-${String(i)}`;
    git(top, "worktree", "add", "-q", "-b", branch, join(root, branch), base);
    const worktreePath = join(root, branch, PROJECT);
    execFileSync(process.execPath, ["-e", `require("node:fs").writeFileSync(${JSON.stringify(file)}, "by ${branch}\\n")`], { cwd: worktreePath });
    git(worktreePath, "add", "--", file);
    git(worktreePath, "commit", "-q", "-m", branch);
    return { letter: i === 0 ? ("A" as const) : ("B" as const), branch, worktreePath, declaredFiles: [file] };
  });
}

test("the parts of a subfolder are combined, aborted and committed without touching what a person has staged and changed beside it", async (t) => {
  const { top, dir } = await subfolder(t);
  const mine = await personsWork(top);
  const before = await mine.look();
  const parts = await twoParts(t, top, mine.start, ["ä 1.txt", "b.txt"]);
  const input = { repoDir: dir, baseSha: mine.start, parts };

  const first = await combineParts(input);
  assert.deepEqual(first, { ok: true, mergedFiles: ["b.txt", "ä 1.txt"] });
  assert.deepEqual(await mine.look(), before, "while the merge is in progress");
  assert.match(await abortMerge(dir), /the main repository is as it was/);
  assert.deepEqual(await mine.look(), before, "after the abort");
  assert.equal(git(top, "status", "--porcelain", "--", PROJECT), "");

  assert.equal((await combineParts(input)).ok, true);
  const committed = await commitCombine({ repoDir: dir, phase: 1, parts: ["A", "B"], mergedFiles: ["ä 1.txt", "b.txt"] });
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.deepEqual([...(await changedPaths(dir, mine.start, "HEAD"))].sort(), ["b.txt", "ä 1.txt"]);
  assert.deepEqual(await mine.look(), before, "after the commit");
  assert.equal(git(top, "status", "--porcelain", "--", PROJECT), "");
});

test("a merge that fails in a subfolder is undone, names the conflict from the project's folder, and leaves the person's files as they were", async (t) => {
  const { top, dir } = await subfolder(t);
  const mine = await personsWork(top);
  const before = await mine.look();
  const parts = await twoParts(t, top, mine.start, ["ä.txt", "ä.txt"]);
  const merged = await mergeBranches(dir, mine.start, [parts[0]?.branch ?? "", parts[1]?.branch ?? ""]);
  assert.equal(merged.ok, false);
  assert.match(JSON.stringify(merged), /the parts conflict in ä\.txt|git merge failed/);
  assert.doesNotMatch(JSON.stringify(merged), /mein prøjekt\/app 数\/ä\.txt/);
  assert.deepEqual(await mine.look(), before);
  assert.equal(git(top, "status", "--porcelain", "--", PROJECT), "");
});

test("a part that left a change beside the project uncommitted in its own copy is not merged, and the reason names it", async (t) => {
  const { top, dir, start } = await subfolder(t);
  const parts = await twoParts(t, top, start, ["a.txt", "b.txt"]);
  await writeFile(join(parts[0]?.worktreePath ?? "", "..", "..", "plan.md"), "changed by the part\n");
  assert.match(JSON.stringify(await combineParts({ repoDir: dir, baseSha: start, parts })), /Part A changed \.\.\/\.\.\/plan\.md outside the project's folder/);
});

test("a project opened through a link: the repository's real top is found, and nothing is written where .. of the link leads", async (t) => {
  const { top, dir, start } = await subfolder(t);
  const base = await mkdtemp(join(tmpdir(), "ks-link-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  // "../.." of the link is `base`, where the person has a file of the same name.
  await mkdir(join(base, "links"));
  const link = join(base, "links", "short");
  await symlink(dir, link, "junction");
  const bystander = join(base, PROJECT, "plan.md");
  await mkdir(join(bystander, ".."), { recursive: true });
  await writeFile(bystander, "in no repository\n");

  assert.equal(git(await repositoryTop(link), "rev-parse", "--show-prefix"), "");
  assert.equal(await blobOidAt(await repositoryTop(link), start, `${PROJECT}/plan.md`), await blobOidAt(dir, start, "plan.md"));
  const box = await afterApproval(() => createSandbox(link));
  t.after(() => box.cleanup());
  assert.equal(existsSync(join(box.dir, "package.json")), true);

  await writeFile(join(dir, "plan.md"), "the cut-off turn's work\n");
  const snapshot = await takeResumeSnapshot(link, "run", 0);
  assert.ok(snapshot !== null);
  await resetHard(link, start);
  assert.equal((await readFile(join(dir, "plan.md"), "utf8")).replace("\r\n", "\n"), "the project's plan\n"); // Git for Windows writes CRLF by default
  await restoreResumeSnapshot(link, snapshot);
  assert.equal(await readFile(join(dir, "plan.md"), "utf8"), "the cut-off turn's work\n");
  assert.equal(await readFile(bystander, "utf8"), "in no repository\n");
  await stageAllAndCommit(link, "through the link");
  assert.deepEqual([...(await changedPaths(dir, start, "HEAD"))], ["plan.md"]);
  assert.equal(git(top, "status", "--porcelain", "--", "plan.md"), "");
});

test("a submodule beside the project is seen from the subfolder", async (t) => {
  const { top, dir, start } = await subfolder(t);
  assert.equal(await repositoryHasSubmodules(dir), false);
  git(top, "update-index", "--add", "--cacheinfo", `160000,${start},beside`);
  git(top, "commit", "-q", "-m", "a submodule");
  assert.equal(await repositoryHasSubmodules(dir), true);
});

test("KStack's own hand-over commits and records use the project's names in a subfolder", async (t) => {
  const { top, dir, start } = await subfolder(t);
  await mkdir(join(dir, "runs", "run-1", "step14"), { recursive: true });
  await writeFile(join(dir, "runs", "run-1", "step14", "note.md"), "x\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "chore: step 14 handoff for phase 1 of OSA run run-1");
  assert.equal(await skipHandoffCommits(dir, "run-1", await revParse(dir, "HEAD")), start);

  await writeFile(join(top, "plan.md"), "changed beside the project\n");
  await writeFile(join(dir, "a.txt"), "a\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "work");
  const facts: HandoverFacts = {
    phase: 1, isFinalPhase: false, artifactPath: "runs/run-1/spec/PHASE_2_SPEC.md", specPath: "s.md", babyPrdPath: "p.md", contextPath: "c.md", baseSha: start, mergeSha: start,
    parts: [], commits: [], commitCount: 0, changed: [], seamLines: [], suiteDeferred: false,
  };
  const req = { repoDir: dir, runId: "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e", phase: 1, turnIndex: 0, provider: "claude-code" } as never;
  const record = await codeTurnFor(facts, "record").record({ req, branch: "main", headBefore: start, headAfter: await revParse(dir, "HEAD"), startedAt: "2026-12-01T10:00:00.000Z", completedAt: "2026-12-01T10:00:01.000Z" });
  assert.doesNotMatch(JSON.stringify(record), /\.\.\/|mein prøjekt/, "it names the project's files only, as the project does");
});

/** Points the temporary folder of this process at one of its own until the test ends, and returns it. */
async function ownTemp(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ks-temp-"));
  const names = ["TMPDIR", "TEMP", "TMP"];
  const before = names.map((n) => process.env[n]);
  for (const n of names) process.env[n] = dir;
  t.after(async () => {
    names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  return dir;
}

test("a merge in a subfolder that another git command keeps out of the staging area is taken back, and the next try succeeds", async (t) => {
  const { top, dir } = await subfolder(t);
  const mine = await personsWork(top);
  const before = await mine.look();
  const parts = await twoParts(t, top, mine.start, ["a.txt", "b.txt"]);
  const input = { repoDir: dir, baseSha: mine.start, parts };
  const lock = join(top, ".git", "index.lock");
  const busy = await combineParts(input, { afterMerge: () => writeFile(lock, "") });
  await rm(lock);
  assert.equal(busy.ok, false);
  assert.match(JSON.stringify(busy), /could not be taken into the staging area/);
  assert.equal(existsSync(join(dir, "a.txt")) || existsSync(join(dir, "b.txt")), false, "no merged file is left behind");
  assert.deepEqual(await mine.look(), before);
  assert.equal((await combineParts(input)).ok, true);
});

test("a merge that deletes a file in a subfolder is taken over whole, and no temporary copy is left", async (t) => {
  const { top, dir } = await subfolder(t);
  await writeFile(join(dir, "old.txt"), "old\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "old");
  const mine = await personsWork(top);
  const [a, b] = await twoParts(t, top, mine.start, ["a.txt", "b.txt"]);
  assert.ok(a !== undefined && b !== undefined);
  git(a.worktreePath, "rm", "-q", "old.txt");
  git(a.worktreePath, "commit", "-q", "-m", "delete");
  const temp = await ownTemp(t);
  const combined = await combineParts({ repoDir: dir, baseSha: mine.start, parts: [{ ...a, declaredFiles: ["a.txt", "old.txt"] }, b] });
  assert.deepEqual(combined, { ok: true, mergedFiles: ["a.txt", "b.txt", "old.txt"] });
  assert.equal((await commitCombine({ repoDir: dir, phase: 1, parts: ["A", "B"], mergedFiles: ["a.txt", "b.txt", "old.txt"] })).ok, true);
  assert.equal(git(top, "status", "--porcelain", "--", PROJECT), "");
  assert.deepEqual(await readdir(temp), []);
});

test("the parts of a subfolder that is opened through a link are combined and committed, and an unfinished merge is seen", async (t) => {
  const { top, dir, start } = await subfolder(t);
  const root = await mkdtemp(join(tmpdir(), "ks-link-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const opened = join(root, "short");
  await symlink(dir, opened, "junction");
  const parts = await twoParts(t, top, start, ["a.txt", "b.txt"]);
  assert.deepEqual(await combineParts({ repoDir: opened, baseSha: start, parts }), { ok: true, mergedFiles: ["a.txt", "b.txt"] });
  const safety = await checkResumeSafety({ repoDir: opened, requiredAncestors: [] });
  assert.match(safety.ok ? "" : safety.reasons.join("; "), /a merge is in progress/);
  assert.equal((await commitCombine({ repoDir: opened, phase: 1, parts: ["A", "B"], mergedFiles: ["a.txt", "b.txt"] })).ok, true);
});

test("an unfinished merge in a subfolder: the person is told that aborting it by hand deletes what is staged elsewhere", async (t) => {
  const { top, dir, start } = await subfolder(t);
  const [part] = await twoParts(t, top, start, ["a.txt", "b.txt"]);
  git(top, "merge", "-q", "--no-ff", "--no-commit", part?.branch ?? "");
  const inSubfolder = await checkResumeSafety({ repoDir: dir, requiredAncestors: [] });
  assert.match(inSubfolder.ok ? "" : inSubfolder.reasons.join("; "), /copy the files you have staged in other folders.*then run `git status` and `git merge --abort`, which deletes staged work in all folders/);
  const atTop = await checkResumeSafety({ repoDir: top, requiredAncestors: [] });
  assert.deepEqual(atTop, { ok: false, reasons: ["a merge is in progress; finish it or abort it first"] });
});

test("the place of the project is never guessed, and uncommitted files beside it are not listed", async (t) => {
  const { top, dir } = await subfolder(t);
  await writeFile(join(top, "beside.txt"), "x\n");
  await writeFile(join(dir, "mine.txt"), "x\n");
  assert.deepEqual((await uncommittedPaths(dir)).map((p) => p.path), ["mine.txt"]);
  await rm(join(top, ".git", "HEAD"));
  await assert.rejects(projectPrefix(dir), /git rev-parse --show-prefix failed/);
});
