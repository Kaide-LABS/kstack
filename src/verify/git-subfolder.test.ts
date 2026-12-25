// A project in a subfolder of a larger repository: every name the project uses (the plan, the records, the parts' files) counts from its own folder,
// while `git diff` and `<commit>:<path>` count from the top of the repository.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { createSandbox } from "../agents/application.ts";
import { combineParts } from "../dispatch/parts-combine.ts";
import { restoreResumeSnapshot, takeResumeSnapshot } from "../dispatch/resume-snapshot.ts";
import { setAsideScratchFiles } from "../dispatch/scratch-guard.ts";
import { takeoverFacts } from "../dispatch/takeover-note.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { suitePassesAtHead } from "../premortem/premortem.ts";
import { blobContentAt, blobOidAt, changedPaths, changedPathsNoRenames, resetHard, revParse } from "./git.ts";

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
  await writeFile(join(dir, "package.json"), '{"scripts":{"test":"node -e \\"process.exit(require(\'node:fs\').existsSync(\'plan.md\') ? 0 : 1)\\""}}\n');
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

test("uncommitted work in a subfolder and beside it is kept and put back where it was", async (t) => {
  const { top, dir, start } = await subfolder(t);
  await writeFile(join(dir, "neu ä.txt"), "mine\n");
  await writeFile(join(top, "plan.md"), "edited\n");
  const snapshot = await takeResumeSnapshot(dir, "run", 0);
  assert.ok(snapshot !== null);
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
  const box = await createSandbox(dir);
  t.after(() => box.cleanup());
  // Git for Windows checks a clone out with CRLF by default.
  assert.equal((await readFile(join(box.dir, "plan.md"), "utf8")).replace("\r\n", "\n"), "the project's plan\n");
  assert.equal(await suitePassesAtHead(dir), "passed");
});
