import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stageAllAndCommit, uncommittedPaths } from "./git.ts";

// Files under `.osa/` are rewritten while a run works, and a `git add` that reads one mid-write fails. A race cannot be asked for on demand, so these
// tests make any read of an `.osa/` file by git fail: a required clean filter that always exits 1.

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

async function makeRepo(ignore: string | null): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "osa-git-skip-"));
  git(repo, "init", "-q");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "filter.unreadable.clean", "exit 1");
  git(repo, "config", "filter.unreadable.required", "true");
  await writeFile(join(repo, ".gitattributes"), ".osa/** filter=unreadable\n", "utf8");
  if (ignore !== null) await writeFile(join(repo, ".gitignore"), `${ignore}\n`, "utf8");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "start");
  await mkdir(join(repo, ".osa", "runs", "r"), { recursive: true });
  await writeFile(join(repo, ".osa", "runs", "r", "live-turns.json"), "{}\n", "utf8");
  await writeFile(join(repo, "work.txt"), "work\n", "utf8");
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
