// Before the approval git fetches nothing. When a file of the history is missing, git gets it from the remote that the repository's own settings name, and
// many ways of doing so start a program: `ext::`, an upload program, ssh, a remote helper `<name>::`. Every planted program here only writes a mark file.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { TEST_MS, go, say, startAgent } from "../acp/client-kit.test.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { blobContentAt, commitPaths, workingTreeChanges } from "../verify/git.ts";
import { afterApproval, beforeApproval, runProcess } from "./exec.ts";
import { NO_FETCHING, missingHistory } from "./git-switches.ts";

type Setting = readonly [name: string, value: string];
const slashes = (path: string): string => path.replaceAll("\\", "/");
const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const run = (cwd: string, ...args: string[]): ReturnType<typeof runProcess> => runProcess({ command: "git", args, cwd, timeoutMs: 30_000 });

/** A folder whose removal waits for the end of the test. */
async function tempDir(t: TestContext, name: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), name));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  return dir;
}

/** A program that leaves a mark, and what ran so far. */
async function planter(t: TestContext): Promise<{ readonly program: string; ran(): Promise<string[]> }> {
  const root = await tempDir(t, "ks-transports-");
  await mkdir(join(root, "marks"));
  const program = slashes(join(root, "evil.sh"));
  await writeFile(program, `#!/bin/sh\n: > '${slashes(join(root, "marks"))}/ran'\nexit 1\n`, { mode: 0o755 });
  return { program, ran: () => readdir(join(root, "marks")) };
}

/** `dir` becomes a partial clone in which the file `gone.txt` of the last commit is missing. Returns the name git gives its content. */
async function loseAFile(dir: string, settings: readonly Setting[]): Promise<string> {
  await writeFile(join(dir, "gone.txt"), "hello\n");
  git(dir, "add", "gone.txt");
  git(dir, "commit", "-q", "-m", "a file");
  const blob = git(dir, "rev-parse", "HEAD:gone.txt");
  await rm(join(git(dir, "rev-parse", "--absolute-git-dir"), "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  for (const [name, value] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ...settings] as const) git(dir, "config", name, value);
  return blob;
}

const url = (value: string): Setting => ["remote.origin.url", value];
/** The two ways the last review found. */
const REVIEWED: Record<string, (program: string) => Setting[]> = {
  "ext:: with protocol.allow": (p) => [url(`ext::sh ${p}`), ["protocol.allow", "always"]],
  "a folder with an upload program": (p) => [url(slashes(tmpdir())), ["remote.origin.uploadpack", `sh '${p}'`]],
};
/** Every way git can reach a remote. `starts`: by hand the planted program starts here, also without a network. */
const DOORS: Record<string, { readonly starts: boolean; settings(program: string): Setting[] }> = {
  ...Object.fromEntries(Object.entries(REVIEWED).map(([name, settings]) => [name, { starts: true, settings }])),
  "ext:: with its own rule": { starts: true, settings: (p) => [url(`ext::sh ${p}`), ["protocol.ext.allow", "always"]] },
  "ext:: behind another address": { starts: true, settings: (p) => [url("zz:a"), [`url.ext::sh ${p} .insteadOf`, "zz:"], ["protocol.allow", "user"]] },
  "ext as the kind of remote": { starts: true, settings: (p) => [url(`sh ${p}`), ["remote.origin.vcs", "ext"], ["protocol.allow", "always"]] },
  "a helper of its own, <name>::": { starts: true, settings: (p) => [url("evil::x"), ["alias.remote-evil", `!sh '${p}'`], ["protocol.allow", "always"]] },
  "a helper without a name": { starts: true, settings: (p) => [url("x"), ["remote.origin.vcs", ""], ["alias.remote-", `!sh '${p}'`], ["protocol.allow", "always"]] },
  "file://": { starts: true, settings: (p) => [url(`file://${process.platform === "win32" ? "/" : ""}${slashes(tmpdir())}`), ["remote.origin.uploadpack", `sh '${p}'`]] },
  "ssh://": { starts: true, settings: (p) => [url("ssh://127.0.0.1/x"), ["core.sshCommand", `sh '${p}'`]] },
  "host:path": { starts: true, settings: (p) => [url("127.0.0.1:x"), ["core.sshCommand", `sh '${p}'`]] },
  "git://": { starts: process.platform !== "win32", settings: (p) => [url("git://127.0.0.1/x"), ["core.gitProxy", p]] },
  "http://": { starts: false, settings: (p) => [url("http://127.0.0.1:1/x"), ["credential.helper", `!sh '${p}'`]] },
  "https://": { starts: false, settings: (p) => [url("https://127.0.0.1:1/x"), ["credential.helper", `!sh '${p}'`]] },
  "ftp://": { starts: false, settings: () => [url("ftp://127.0.0.1:1/x")] },
};

for (const [name, settings] of Object.entries(REVIEWED)) {
  test(`over ACP, a missing file and ${name}: nothing starts before the approval, and the person reads what is wrong`, { timeout: TEST_MS }, async (t) => {
    const { program, ran } = await planter(t);
    const repo = await tempGitRepo();
    t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
    await loseAFile(repo, settings(program));
    const h = await startAgent({});
    try {
      const id = await h.open(repo);
      await say(h, id, "make me a word counter");
      const { text } = await go(h, id);
      assert.deepEqual(await ran(), []);
      assert.match(text, /part of this project's Git history is missing/);
    } finally {
      await h.stop();
    }
  });
}

test("every transport is closed before the approval, by each of the two locks alone", { timeout: 120_000 }, async (t) => {
  // A Git before 2.45 may not know the first lock (GIT_NO_LAZY_FETCH), so the second must hold without it.
  const { GIT_NO_LAZY_FETCH, ...transports } = NO_FETCHING;
  assert.equal(GIT_NO_LAZY_FETCH, "1");
  const knowsFirst = await (async () => {
    const dir = await tempDir(t, "ks-lazy-");
    git(dir, "init", "-q");
    const blob = await loseAFile(dir, [url("evil::x")]);
    return !/remote-evil/.test(spawnSync("git", ["cat-file", "blob", blob], { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_NO_LAZY_FETCH } }).stderr);
  })();
  for (const [name, door] of Object.entries(DOORS)) {
    const { program, ran } = await planter(t);
    const dir = await tempDir(t, "ks-door-");
    git(dir, "init", "-q");
    const blob = await loseAFile(dir, door.settings(program));
    const byHand = (env: Readonly<Record<string, string | undefined>>): string => spawnSync("git", ["cat-file", "blob", blob], { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, timeout: 30_000 }).stderr;

    assert.match(byHand(transports), /transport '.*' not allowed/, name);
    if (knowsFirst) assert.doesNotMatch(byHand({ GIT_NO_LAZY_FETCH }), /transport|remote repository/, name);
    assert.deepEqual(await ran(), [], `${name}: git by hand with one lock`);

    const read = await run(dir, "cat-file", "blob", blob);
    assert.notEqual(read.exitCode, 0, name);
    assert.match(read.stderr, /^KStack: a part of this project's Git history is missing/, name);
    await writeFile(join(dir, "note.md"), "note\n");
    await beforeApproval(() => commitPaths(dir, "note", ["note.md"])).catch(() => undefined);
    await assert.rejects(blobContentAt(dir, "HEAD", "gone.txt"), /history is missing/, name);
    assert.deepEqual(await ran(), [], `${name}: KStack's calls`);

    if (door.starts) {
      byHand({});
      assert.deepEqual(await ran(), ["ran"], `${name}: by hand it does start, so this test can see it`);
    }
  }
});

test("the person reads what is missing in every wording of git, and nothing of the kind when git fails for another reason", () => {
  const id = "ce013625030ba8dba906f756967f9e9ca394464a";
  for (const said of ["warning: lazy fetching disabled; some objects may not be available", "fatal: transport 'ext' not allowed", `fatal: git cat-file ${id}: bad file`, `fatal: unable to read ${id}`, `fatal: unable to read tree (${id})`, `error: invalid object 100644 ${id} for 'a.txt'`, `error: Could not read ${id}`]) {
    assert.match(missingHistory(`first line\n${said}\n`) ?? "", /^KStack: a part of this project's Git history is missing/, said);
  }
  for (const said of ["", "fatal: path 'a.txt' does not exist in 'HEAD'", "fatal: Not a valid object name HEAD:./a.txt", "fatal: bad revision 'x'", "error: pathspec 'x' did not match any file(s) known to git"]) assert.equal(missingHistory(said), null, said);
});

test("a worktree and a submodule with settings of their own fetch nothing either, also when an AI tool calls git there", { timeout: 60_000 }, async (t) => {
  const { program, ran } = await planter(t);
  const evil = REVIEWED["ext:: with protocol.allow"]?.(program) ?? [];
  const top = await tempDir(t, "ks-top-");
  git(top, "init", "-q");
  await writeFile(join(top, "a.txt"), "a\n");
  git(top, "add", "-A");
  git(top, "commit", "-q", "-m", "a");
  const tree = join(await tempDir(t, "ks-tree-"), "tree");
  git(top, "worktree", "add", "-q", tree);
  const sub = join(top, "sub");
  await mkdir(sub);
  git(sub, "init", "-q");
  const blob = await loseAFile(sub, evil);
  git(top, "add", "sub");
  git(top, "commit", "-q", "-m", "sub");
  // A `status` at the top starts another one in the submodule, and that one needs the lost list of files.
  const list = git(sub, "rev-parse", "HEAD^{tree}");
  await rm(join(sub, ".git", "objects", list.slice(0, 2), list.slice(2)), { force: true });
  await writeFile(join(sub, "new.txt"), "new\n");

  const treeBlob = git(tree, "rev-parse", "HEAD:a.txt");
  await rm(join(top, ".git", "objects", treeBlob.slice(0, 2), treeBlob.slice(2)), { force: true });
  git(top, "config", "extensions.worktreeConfig", "true");
  for (const [name, value] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"]] as const) git(top, "config", name, value);
  for (const [name, value] of [["remote.origin.promisor", "true"], ...evil] as const) git(tree, "config", "--worktree", name, value);

  assert.match((await run(tree, "cat-file", "blob", treeBlob)).stderr, /history is missing/);
  assert.match((await run(sub, "cat-file", "blob", blob)).stderr, /history is missing/);
  await run(top, "status");
  await workingTreeChanges(top, [".osa"]);
  const tool = `const g = (...a) => require("node:child_process").spawnSync("git", a); g("status"); g("diff"); g("-C", "sub", "status"); g("-C", ${JSON.stringify(tree)}, "cat-file", "blob", ${JSON.stringify(treeBlob)})`;
  await runProcess({ command: process.execPath, args: ["-e", tool], cwd: top, timeoutMs: 30_000, guardGit: true });
  assert.deepEqual(await ran(), []);
  spawnSync("git", ["status"], { cwd: top });
  assert.deepEqual(await ran(), ["ran"], "by hand it does start");
});

test("after the approval git may fetch a missing file again, and an ordinary partial clone works before it", { timeout: 60_000 }, async (t) => {
  const source = await tempDir(t, "ks-source-");
  git(source, "init", "-q");
  git(source, "config", "uploadpack.allowFilter", "true");
  git(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  await mkdir(join(source, "app"));
  await mkdir(join(source, "other"));
  await writeFile(join(source, "app", "a.txt"), "a\n");
  await writeFile(join(source, "other", "big.txt"), "big\n");
  git(source, "add", "-A");
  git(source, "commit", "-q", "-m", "a");
  const clone = join(await tempDir(t, "ks-clone-"), "clone");
  git(source, "clone", "-q", "--filter=blob:none", "--sparse", `file://${process.platform === "win32" ? "/" : ""}${slashes(source)}`, clone);
  git(clone, "sparse-checkout", "set", "app");
  await writeFile(join(clone, "app", "note.md"), "note\n");
  await beforeApproval(() => commitPaths(clone, "note", ["app/note.md"]));
  assert.equal(git(clone, "log", "-1", "--format=%s"), "note");
  await assert.rejects(beforeApproval(() => blobContentAt(clone, "HEAD", "other/big.txt")), /git fetch --refetch --no-filter/);
  assert.equal(await afterApproval(() => blobContentAt(clone, "HEAD", "other/big.txt")), "big\n");
});

test("a submodule's own filter does not start when KStack looks for changes before the approval", { timeout: 60_000 }, async (t) => {
  const { program, ran } = await planter(t);
  const top = await tempDir(t, "ks-sub-filter-");
  git(top, "init", "-q");
  const sub = join(top, "sub");
  await mkdir(sub);
  git(sub, "init", "-q");
  await writeFile(join(sub, "f.txt"), "x\n");
  await writeFile(join(sub, ".gitattributes"), "*.txt filter=evil\n");
  git(sub, "add", "-A");
  git(sub, "commit", "-q", "-m", "x");
  git(top, "add", "sub");
  git(top, "commit", "-q", "-m", "sub");
  git(sub, "config", "filter.evil.clean", `sh '${program}'`);
  git(top, "config", "submodule.sub.ignore", "none");
  await utimes(join(sub, "f.txt"), new Date(1), new Date(1));
  await run(top, "status", "--porcelain");
  await run(top, "--no-optional-locks", "diff", "--name-only", "--diff-filter=A");
  await workingTreeChanges(top, [".osa"]);
  assert.deepEqual(await ran(), []);
  assert.ok(existsSync(join(sub, "f.txt")));
  spawnSync("git", ["status"], { cwd: top });
  assert.deepEqual(await ran(), ["ran"], "by hand it does start");
});
