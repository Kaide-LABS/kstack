// A commit KStack makes itself, when the run is cancelled in the middle of it: finished when the run asked for that, stopped as before when it did not.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { afterApproval, runCancelScope, runWithWholeCommits } from "../util/exec.ts";
import { commitEmpty, commitPaths, revParse, stageAllAndCommit } from "./git.ts";

const COMMITS: Readonly<Record<string, (dir: string) => Promise<unknown>>> = {
  commitPaths: (dir) => commitPaths(dir, "chore: x", ["x.txt"]),
  stageAllAndCommit: (dir) => stageAllAndCommit(dir, "chore: x"),
  commitEmpty: (dir) => commitEmpty(dir, "chore: x"),
};

/** Runs the commit in a repository whose commits take a while, and cancels the run while git is at it. */
async function cancelledCommit(commit: (dir: string) => Promise<unknown>, whole: boolean): Promise<{ readonly moved: boolean; readonly locked: boolean }> {
  const dir = await tempGitRepo();
  await writeFile(join(dir, "x.txt"), "x\n");
  const before = await revParse(dir, "HEAD");
  const marker = join(dir, ".git", "in-commit").replaceAll("\\", "/");
  await mkdir(join(dir, ".git", "hooks"), { recursive: true });
  await writeFile(join(dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\necho x > "${marker}"\nsleep 1\n`);
  await chmod(join(dir, ".git", "hooks", "pre-commit"), 0o755);
  const abort = new AbortController();
  const run = runCancelScope(abort.signal, () => afterApproval(() => (whole ? runWithWholeCommits(() => commit(dir)) : commit(dir)))).then(() => undefined, () => undefined);
  while (!existsSync(marker)) await new Promise((r) => setTimeout(r, 20));
  abort.abort();
  await run;
  return { moved: (await revParse(dir, "HEAD")) !== before, locked: existsSync(join(dir, ".git", "index.lock")) };
}

for (const [name, commit] of Object.entries(COMMITS)) {
  test(`${name}: a cancel in the middle of the commit`, async () => {
    assert.deepEqual(await cancelledCommit(commit, true), { moved: true, locked: false }, "asked for: finished, and git is free");
    assert.equal((await cancelledCommit(commit, false)).moved, false, "not asked for: stopped, as before");
    const dir = await tempGitRepo();
    await writeFile(join(dir, "x.txt"), "x\n");
    const before = await revParse(dir, "HEAD");
    const over = new AbortController();
    over.abort();
    await assert.rejects(runCancelScope(over.signal, () => runWithWholeCommits(() => commit(dir))), "a run that is cancelled already begins none");
    assert.equal(await revParse(dir, "HEAD"), before);
  });
}
