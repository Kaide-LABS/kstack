// What counts as git's "failed to read <other worktree's admin file>" race, and what does not.

import { test } from "node:test";
import assert from "node:assert/strict";
import { ADD_RACE } from "./worktree.ts";

const MATCH: readonly [string, string][] = [
  ["the relative form", "fatal: failed to read .git/worktrees/p1-a/commondir: No error"],
  ["the relative form, Success", "fatal: failed to read .git/worktrees/other/commondir: Success"],
  ["an absolute path with a space (Linux, a linked worktree of a repository whose path has a space)", "fatal: failed to read /tmp/x/g2 sp/r/.git/worktrees/w1/commondir: Success"],
  ["an absolute Windows path with a space", "fatal: failed to read C:/Users/Jane Doe/proj/.git/worktrees/p1-a/commondir: No error"],
  ["a Windows path with backslashes", "fatal: failed to read C:\\Users\\Jane Doe\\proj\\.git\\worktrees\\p1-a\\commondir: No error"],
  ["gitdir", "fatal: failed to read .git/worktrees/p1-a/gitdir: No error"],
  ["HEAD", "fatal: failed to read .git/worktrees/p1-a/HEAD: No error"],
  ["after progress lines", "Preparing worktree (new branch 'x')\nfatal: failed to read .git/worktrees/p1-a/commondir: No error\n"],
];
const NO_MATCH: readonly [string, string][] = [
  ["a branch checked out elsewhere", "fatal: 'osa/11111111/part-p1-a' is already checked out at '/tmp/x/p1-a'"],
  ["a path that already exists", "fatal: '/tmp/x/p1-a' already exists"],
  ["a branch name conflict", "fatal: a branch named 'osa/11111111/part-p1-a' already exists"],
  ["another file under worktrees", "fatal: failed to read .git/worktrees/p1-a/locked: No error"],
  ["a read failure elsewhere", "fatal: failed to read /tmp/x/.git/config: No error"],
  ["a different failure", "fatal: some other failure"],
  ["an empty string", ""],
];

for (const [name, text] of MATCH) test(`ADD_RACE matches ${name}`, () => assert.equal(ADD_RACE.test(text), true, text));
for (const [name, text] of NO_MATCH) test(`ADD_RACE does not match ${name}`, () => assert.equal(ADD_RACE.test(text), false, text));

// One start is a linear scan; each further "failed to read " adds one more scan, so the worst case is bounded by the size of git's stderr, which is short.
test("ADD_RACE does not blow up on a long line that almost matches", () => {
  const long = `failed to read ${"a/worktrees/".repeat(20_000)}x`;
  const many = "failed to read ".repeat(1_000);
  const started = Date.now();
  assert.equal(ADD_RACE.test(long), false);
  assert.equal(ADD_RACE.test(many), false);
  assert.ok(Date.now() - started < 2_000, `${String(Date.now() - started)} ms`);
});
