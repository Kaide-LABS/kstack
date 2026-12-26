import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { afterApproval } from "../util/exec.ts";
import * as real from "./git.ts";
import { commitPaths, workingTreeChanges, workingTreeFingerprint } from "./git.ts";

// Before the approval the filter that shows whether git opened a file would be off.
const stageAllAndCommit: typeof real.stageAllAndCommit = (...a) => afterApproval(() => real.stageAllAndCommit(...a));
const uncommittedPaths: typeof real.uncommittedPaths = (...a) => afterApproval(() => real.uncommittedPaths(...a));

// Files under `.osa/` are rewritten while a run works, and a `git add` that reads one mid-write fails. A race cannot be asked for on demand, so these
// tests make any read of an `.osa/` file by git fail: a required clean filter that always exits 1.

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

/** `project` is the folder of the project inside the repository ("" = the top). */
async function makeRepo(ignore: string | null, project = ""): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "osa-git-skip-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "filter.unreadable.clean", "exit 1");
  git(repo, "config", "filter.unreadable.required", "true");
  const dir = join(repo, project);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, ".gitattributes"), ".osa/** filter=unreadable\n", "utf8");
  if (ignore !== null) await writeFile(join(dir, ".gitignore"), `${ignore}\n`, "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  await mkdir(join(dir, ".osa", "runs", "r"), { recursive: true });
  await writeFile(join(dir, ".osa", "runs", "r", "live-turns.json"), "{}\n", "utf8");
  await writeFile(join(dir, "work.txt"), "work\n", "utf8");
  return repo;
}

for (const ignore of [null, ".osa/", ".osa", ".osa/*"]) {
  const label = ignore === null ? "not ignored" : `ignored as "${ignore}"`;

  test(`committing and listing the work never reads a file under .osa/ (${label})`, async () => {
    const repo = await makeRepo(ignore);
    try {
      assert.deepEqual((await uncommittedPaths(repo, [".osa"])).map((p) => p.path), ["work.txt"]);
      await stageAllAndCommit(repo, "the work");
      assert.equal(git(repo, "show", "--name-only", "--format=", "HEAD").trim(), "work.txt");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
}

/** The names of the files in the last commit, sorted. */
const committed = (repo: string): string[] => git(repo, "show", "--name-only", "--format=", "HEAD").trim().split("\n").sort();

for (const project of ["", "pkg", "odd [x] name"]) {
  const where = project === "" ? "at the top of the repository" : `in the subfolder "${project}"`;

  test(`a file under .osa/ that was staged by hand is taken out of the staging area (project ${where})`, async () => {
    const repo = await makeRepo(null, project);
    try {
      git(repo, "config", "filter.unreadable.clean", "cat");
      const dir = join(repo, project);
      git(dir, "add", "-f", ".osa/runs/r/live-turns.json");
      await stageAllAndCommit(dir, "the work");
      assert.deepEqual(committed(repo), [join(project, "work.txt").replaceAll("\\", "/")]);
      assert.equal(git(repo, "diff", "--cached", "--name-only").trim(), "", "and nothing is left staged");
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
}

test("names that only look like .osa are committed like any other file, at the top and in a subfolder", async () => {
  const repo = await makeRepo(null, "pkg");
  const lookAlikes = [".osa-notes/a.md", ".osa.md", ".osab", ".os/a.md", "osa/a.md", "src/.osa.ts", "src/.osa-x/a.md"].flatMap((name) => [name, `pkg/${name}`]);
  try {
    for (const name of lookAlikes) {
      await mkdir(join(repo, name, ".."), { recursive: true });
      await writeFile(join(repo, name), "mine\n", "utf8");
    }
    const inPkg = [...lookAlikes.filter((name) => name.startsWith("pkg/")), "pkg/work.txt"].sort();
    assert.deepEqual((await uncommittedPaths(join(repo, "pkg"), [".osa"])).map((p) => `pkg/${p.path}`).sort(), inPkg, "names count from the project's folder");
    await stageAllAndCommit(join(repo, "pkg"), "the work");
    assert.deepEqual(committed(repo), inPkg);
    await rm(join(repo, "pkg", ".osa"), { recursive: true });
    await stageAllAndCommit(repo, "the rest");
    assert.deepEqual(committed(repo), lookAlikes.filter((name) => !name.startsWith("pkg/")).sort());
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

test("the notes of a run in a folder of the project are not a change and are not committed, also when a tool staged them", async () => {
  const repo = await makeRepo(null);
  try {
    await mkdir(join(repo, "fixtures", ".osa"), { recursive: true });
    const before = await workingTreeFingerprint(repo, [".osa"]);
    await writeFile(join(repo, "fixtures", ".osa", "a.json"), "{}\n", "utf8");
    assert.equal(await workingTreeFingerprint(repo, [".osa"]), before);
    assert.deepEqual((await workingTreeChanges(repo, [".osa"])).untracked, ["work.txt"]);
    assert.deepEqual((await uncommittedPaths(repo, [".osa"])).map((p) => p.path), ["work.txt"]);
    git(repo, "add", "fixtures/.osa/a.json");
    // From here on git fails when it opens a file there, as with one that is written at this moment.
    await writeFile(join(repo, "fixtures", ".osa", "a.json"), "{ }\n", "utf8");
    await writeFile(join(repo, ".git", "info", "attributes"), "fixtures/.osa/** filter=unreadable\n", "utf8");
    await stageAllAndCommit(repo, "the work");
    assert.deepEqual(committed(repo), ["work.txt"]);
    await assert.rejects(commitPaths(repo, "notes", ["fixtures/.osa/a.json"]), /refusing to commit/);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});

for (const ignore of [null, ".osa/"]) {
  test(`a project in a subfolder of a larger repository has its .osa/ left alone too (${ignore === null ? "not ignored" : "ignored"})`, async () => {
    const repo = await makeRepo(ignore, "pkg");
    const dir = join(repo, "pkg");
    try {
      const before = await workingTreeFingerprint(dir, [".osa"]);
      await writeFile(join(dir, ".osa", "runs", "r", "live-turns.json"), '{"later":1}\n', "utf8");
      assert.equal(await workingTreeFingerprint(dir, [".osa"]), before, "Harnessify's own writes are not a change");
      assert.deepEqual((await uncommittedPaths(dir, [".osa"])).map((p) => p.path), ["work.txt"]);
      await writeFile(join(repo, "outside.txt"), "beside the project\n", "utf8");
      await stageAllAndCommit(dir, "the work");
      assert.deepEqual(committed(repo), ["pkg/work.txt"], "the file beside the project is the person's");
      assert.equal((await workingTreeChanges(dir, [".osa"])).hasAny, false);
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  });
}
