// A turn that is done again takes the project back (`resetHard`). Nothing it takes away may be gone: it is one commit under `refs/kstack/kept/`,
// and the line KStack shows brings it back. Each test runs in a whole repository and, where it matters, in a folder of a larger one.

import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { afterApproval } from "../util/exec.ts";
import { resetHard } from "./git.ts";
import { keptNote } from "./kept.ts";

const ENV = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
/** By hand: no mark, as a person's. */
const person = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: ENV, stdio: ["ignore", "pipe", "pipe"] }).trim();
/** As an AI tool that KStack started for a build. */
const tool = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...ENV, GIT_REFLOG_ACTION: "kstack-build" }, stdio: ["ignore", "pipe", "pipe"] }).trim();
const read = async (path: string): Promise<string> => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");
const put = (dir: string, name: string, text: string): Promise<void> => writeFile(join(dir, name), text, "utf8");
const redo = (dir: string, rev: string, options?: Parameters<typeof resetHard>[2]) => afterApproval(() => resetHard(dir, rev, options));
const keptRefs = (dir: string): string[] => person(dir, "for-each-ref", "--format=%(refname)", "refs/kstack/").split("\n").filter((r) => r !== "");

interface Project {
  readonly top: string;
  readonly dir: string;
  /** The commit a redo goes back to. */
  readonly base: string;
}

async function project(sub: boolean, t: { after: (fn: () => Promise<void>) => void }): Promise<Project> {
  const top = await realpath(await mkdtemp(join(tmpdir(), "osa-kept-")));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  person(top, "init", "-q", "-b", "main");
  person(top, "config", "core.autocrlf", "false");
  const dir = sub ? join(top, "pkg") : top;
  await mkdir(dir, { recursive: true });
  if (sub) await put(top, "beside.txt", "beside\n");
  for (const f of ["edited.txt", "staged.txt", "both.txt", "tool.txt"]) await put(dir, f, "base\n");
  person(top, "add", "-A");
  person(top, "commit", "-qm", "base");
  return { top, dir, base: person(top, "rev-parse", "HEAD") };
}

/** Runs the line of the note, as the person would. */
function bringBack(note: string): void {
  const line = /`(git -C [^`]*cherry-pick[^`]*)`/.exec(note)?.[1];
  assert.ok(line !== undefined, note);
  execSync(line, { stdio: "pipe", env: ENV });
}

for (const sub of [false, true]) {
  const where = sub ? "a folder of a larger repository" : "a whole repository";

  test(`a redo keeps edited, staged and new files that the AI tool's commit took along (${where})`, async (t) => {
    const { top, dir, base } = await project(sub, t);
    await put(dir, "new.txt", "new\n");
    await put(dir, "added.txt", "added\n");
    await put(dir, "edited.txt", "the person's edit\n");
    person(dir, "add", "added.txt");
    tool(dir, "add", "-A", "--", ".");
    tool(dir, "commit", "-qm", "the tool's commit");
    const kept = await redo(dir, base);
    assert.equal(await read(join(dir, "edited.txt")), "base\n", "the project was put back");
    assert.ok(!existsSync(join(dir, "added.txt")));
    assert.ok(kept !== null);
    const note = await keptNote(kept);
    assert.match(note, /the tool's commit/);
    bringBack(note);
    for (const [f, text] of [["new.txt", "new\n"], ["added.txt", "added\n"], ["edited.txt", "the person's edit\n"]] as const) assert.equal(await read(join(dir, f)), text, f);
    assert.equal(person(top, "stash", "list"), "", "the person's stash list is not used");
  });

  test(`a redo keeps what is not committed: edits, staged versions, ignored files in the way (${where})`, async (t) => {
    const { dir, base: first } = await project(sub, t);
    // At the commit gone back to, `secret.txt` is a tracked file; later it is taken out and ignored, and the person has one of their own.
    await put(dir, "secret.txt", "tracked\n");
    person(dir, "add", "secret.txt");
    person(dir, "commit", "-qm", "with a secret");
    const base = person(dir, "rev-parse", "HEAD");
    assert.notEqual(base, first);
    person(dir, "rm", "-q", "secret.txt");
    await put(dir, ".gitignore", "secret.txt\n");
    await put(dir, "tool.txt", "the tool's\n");
    tool(dir, "add", ".gitignore", "tool.txt");
    tool(dir, "commit", "-qm", "the tool's commit");
    await put(dir, "secret.txt", "the person's own secret\n");
    await put(dir, "edited.txt", "an edit\n");
    await put(dir, "staged.txt", "staged\n");
    person(dir, "add", "staged.txt");
    await put(dir, "both.txt", "the staged version\n");
    person(dir, "add", "both.txt");
    await put(dir, "both.txt", "the later version\n");
    // A file git does not know and that is in nobody's way stays where it is.
    await put(dir, "loose.txt", "loose\n");
    const kept = await redo(dir, base);
    assert.equal(await read(join(dir, "secret.txt")), "tracked\n");
    assert.equal(await read(join(dir, "loose.txt")), "loose\n");
    assert.ok(kept !== null);
    for (const [f, text] of [["secret.txt", "the person's own secret\n"], ["edited.txt", "an edit\n"], ["staged.txt", "staged\n"], ["both.txt", "the later version\n"]] as const) {
      assert.equal(person(dir, "show", `${kept.ref}:./${f}`), text.trim(), f);
    }
    assert.ok(kept.indexRef !== null, "the staged version differs from the file");
    assert.equal(person(dir, "show", `${kept.indexRef}:./both.txt`), "the staged version");
    assert.match(await keptNote(kept), /staged/);
  });

  test(`a redo with nothing to lose keeps nothing (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    await put(dir, "loose.txt", "loose\n");
    assert.equal(await redo(dir, base), null);
    tool(dir, "commit", "-qm", "an empty commit of the tool", "--allow-empty");
    assert.equal(await redo(dir, base), null);
    assert.deepEqual(keptRefs(dir), []);
  });

  for (const flag of ["assume-unchanged", "skip-worktree"] as const) {
    test(`a redo does nothing over an edit hidden with --${flag}, and goes over such a file without one (${where})`, async (t) => {
      const { dir, base } = await project(sub, t);
      await put(dir, "tool.txt", "the tool's\n");
      tool(dir, "commit", "-qm", "the tool's commit", "--", "tool.txt");
      const head = person(dir, "rev-parse", "HEAD");
      person(dir, "update-index", `--${flag}`, "tool.txt");
      await put(dir, "tool.txt", "a hidden edit\n");
      await assert.rejects(redo(dir, base), /not to look at/);
      assert.equal(person(dir, "rev-parse", "HEAD"), head);
      assert.equal(await read(join(dir, "tool.txt")), "a hidden edit\n");
      // The same content as committed, written at another time: git does not look, and would take it for changed.
      await put(dir, "tool.txt", "the tool's\n");
      await utimes(join(dir, "tool.txt"), new Date(2001, 0, 1), new Date(2001, 0, 1));
      await redo(dir, base);
      assert.equal(await read(join(dir, "tool.txt")), "base\n");
    });
  }

  test(`a redo does nothing while a merge of the person is not finished (${where})`, async (t) => {
    const { top, dir, base } = await project(sub, t);
    person(top, "checkout", "-q", "-b", "other");
    await put(dir, "both.txt", "theirs\n");
    person(top, "commit", "-qam", "theirs");
    person(top, "checkout", "-q", "main");
    await put(dir, "both.txt", "ours\n");
    tool(top, "commit", "-qam", "the tool's commit");
    const head = person(top, "rev-parse", "HEAD");
    assert.throws(() => person(top, "merge", "-q", "other"));
    await put(dir, "both.txt", "half solved\n");
    await assert.rejects(redo(dir, base), /not finished/);
    assert.equal(person(top, "rev-parse", "HEAD"), head);
    assert.equal(await read(join(dir, "both.txt")), "half solved\n");
    assert.ok(existsSync(join(top, ".git", "MERGE_HEAD")));
  });

  test(`a redo does nothing when what it would take away cannot be kept (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    person(dir, "config", "filter.broken.clean", "false");
    person(dir, "config", "filter.broken.required", "true");
    await put(dir, "edited.txt", "an edit\n");
    await put(dir, ".gitattributes", "edited.txt filter=broken\n");
    await assert.rejects(redo(dir, base), /could not keep/);
    assert.equal(await read(join(dir, "edited.txt")), "an edit\n");
  });
}

test("the person's commit that an AI tool rewrote is kept and named", async (t) => {
  const { dir, base } = await project(false, t);
  await put(dir, "mine.txt", "mine\n");
  person(dir, "add", "mine.txt");
  person(dir, "commit", "-qm", "the person's commit");
  tool(dir, "rebase", "-q", "--force-rebase", base);
  const kept = await redo(dir, base);
  assert.ok(kept !== null && !existsSync(join(dir, "mine.txt")));
  const note = await keptNote(kept);
  assert.match(note, /the person's commit/);
  bringBack(note);
  assert.equal(await read(join(dir, "mine.txt")), "mine\n");
});

test("keeping starts no hook of the project, and a redo does not reach into a submodule, whatever the settings say", async (t) => {
  const inner = await project(false, t);
  const { dir } = await project(false, t);
  person(dir, "-c", "protocol.file.allow=always", "submodule", "add", "-q", inner.dir, "module");
  person(dir, "commit", "-qm", "a submodule");
  const base = person(dir, "rev-parse", "HEAD");
  await put(dir, "edited.txt", "the tool's\n");
  tool(dir, "commit", "-qam", "the tool's commit");
  await put(join(dir, "module"), "edited.txt", "the person's edit in the submodule\n");
  person(dir, "config", "submodule.recurse", "true");
  const log = join(dir, ".git", "hooked");
  await writeFile(join(dir, ".git", "hooks", "reference-transaction"), `#!/bin/sh\ncat >> "${log.replaceAll("\\", "/")}"\n`);
  await chmod(join(dir, ".git", "hooks", "reference-transaction"), 0o755);
  assert.ok((await redo(dir, base)) !== null);
  assert.equal(await read(join(dir, "module", "edited.txt")), "the person's edit in the submodule\n");
  assert.ok(!(existsSync(log) && (await read(log)).includes("refs/kstack/")), "no hook ran for what KStack keeps");
});

test("a redo keeps the files it is told will be written over, also ones git does not know", async (t) => {
  const { dir, base } = await project(false, t);
  await put(dir, "loose.txt", "the person's\n");
  const kept = await redo(dir, base, { also: ["loose.txt"] });
  assert.ok(kept !== null);
  assert.equal(person(dir, "show", `${kept.ref}:loose.txt`), "the person's");
});

test("KStack's own part folders are put back also over commits without the mark", async (t) => {
  const { dir, base } = await project(false, t);
  await put(dir, "edited.txt", "a reviewer's\n");
  person(dir, "commit", "-qam", "no mark");
  assert.equal(await redo(dir, base, { own: true }), null);
  assert.equal(await read(join(dir, "edited.txt")), "base\n");
  assert.deepEqual(keptRefs(dir), []);
});

test("many redos leave one ref each and nothing in the stash list", async (t) => {
  const { dir, base } = await project(false, t);
  for (let i = 0; i < 30; i++) {
    await put(dir, "edited.txt", `attempt ${String(i)}\n`);
    tool(dir, "commit", "-qam", `attempt ${String(i)}`);
    assert.ok((await redo(dir, base)) !== null);
  }
  assert.equal(keptRefs(dir).length, 30);
  assert.equal(person(dir, "stash", "list"), "");
});
