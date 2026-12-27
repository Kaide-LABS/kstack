// A completion marker left by an earlier, committed build is moved aside; any other marker is left for the driver's own halt.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { tempGitRepo } from "./fixtures.test.ts";
import { archiveStaleBuildMarker, archivedMarkerPath } from "./stale-marker.ts";

const RUN = "3ff2966e-8c21-440b-a280-d5ac616e9196";
const git = (repo: string, ...args: string[]): string => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

async function repoWithMarker(committed: boolean): Promise<string> {
  const repo = await tempGitRepo();
  // As in a real run, OSA's own state directory is ignored: committing records the commit in `.osa/own-commits.jsonl`, which is not the repository's work.
  await appendFile(`${repo}/.git/info/exclude`, ".osa/\n", "utf8");
  await writeFile(`${repo}/BUILD_COMPLETE.md`, "# Build complete\n\nAll phases done.\n", "utf8");
  if (committed) {
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "an earlier build finished");
  }
  return repo;
}

test("the archive path names the run that made way for the marker", () => {
  assert.equal(archivedMarkerPath("BUILD_COMPLETE.md", RUN), "docs/previous-builds/BUILD_COMPLETE.before-run-3ff2966e.md");
});

test("no marker: nothing is done", async () => {
  const repo = await tempGitRepo();
  assert.deepEqual(await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN }), { kind: "none" });
});

test("a marker identical to the last commit is moved aside and the move is committed; its text is kept", async () => {
  const repo = await repoWithMarker(true);
  const before = git(repo, "rev-parse", "HEAD");
  const out = await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN });
  assert.equal(out.kind, "archived");
  assert.equal(await exists(`${repo}/BUILD_COMPLETE.md`), false, "the marker is gone from the root, so the driver can start");
  assert.equal(await readFile(`${repo}/docs/previous-builds/BUILD_COMPLETE.before-run-3ff2966e.md`, "utf8"), "# Build complete\n\nAll phases done.\n");
  assert.notEqual(git(repo, "rev-parse", "HEAD"), before, "the move is its own commit");
  assert.equal(git(repo, "status", "--porcelain"), "", "nothing is left uncommitted");
});

test("a marker differing only in line endings still counts as the committed one", async () => {
  const repo = await repoWithMarker(true);
  await writeFile(`${repo}/BUILD_COMPLETE.md`, "# Build complete\r\n\r\nAll phases done.\r\n", "utf8");
  assert.equal((await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN })).kind, "archived");
});

test("a marker that is not committed is left alone (it may belong to a build in progress or another repository)", async () => {
  const repo = await repoWithMarker(false);
  git(repo, "commit", "-q", "--allow-empty", "-m", "head");
  const out = await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN });
  assert.equal(out.kind, "left");
  assert.equal(await exists(`${repo}/BUILD_COMPLETE.md`), true);
});

test("a marker edited since the last commit is left alone", async () => {
  const repo = await repoWithMarker(true);
  await writeFile(`${repo}/BUILD_COMPLETE.md`, "# Build complete\n\nEdited by hand.\n", "utf8");
  const out = await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN });
  assert.equal(out.kind, "left");
  assert.equal(await exists(`${repo}/BUILD_COMPLETE.md`), true);
});

for (const staged of [false, true]) {
  test(`a move that was killed ${staged ? "right before its commit" : "before anything was staged"} is committed the next time; a file with another text at the new place is not`, async () => {
    const repo = await repoWithMarker(true);
    const to = archivedMarkerPath("BUILD_COMPLETE.md", RUN);
    await mkdir(`${repo}/docs/previous-builds`, { recursive: true });
    await rename(`${repo}/BUILD_COMPLETE.md`, `${repo}/${to}`);
    if (staged) git(repo, "add", "-A");
    const text = await readFile(`${repo}/${to}`, "utf8");
    await writeFile(`${repo}/${to}`, "a person's\n", "utf8");
    const before = git(repo, "rev-parse", "HEAD");
    assert.deepEqual(await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN }), { kind: "none" });
    assert.equal(git(repo, "rev-parse", "HEAD"), before);
    await writeFile(`${repo}/${to}`, text, "utf8");
    assert.equal((await archiveStaleBuildMarker({ repoDir: repo, markerRel: "BUILD_COMPLETE.md", runId: RUN })).kind, "archived");
    assert.equal(git(repo, "status", "--porcelain"), "");
    assert.equal(git(repo, "ls-files", "*BUILD_COMPLETE*"), to);
  });
}
