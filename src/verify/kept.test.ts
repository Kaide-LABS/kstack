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

/** A file git was told not to look at, which the turn did not touch, and a commit of the tool elsewhere. */
async function hidden(sub: boolean, flag: string, t: Parameters<typeof project>[1]): Promise<Project & { head: string }> {
  const p = await project(sub, t);
  await put(p.dir, "tool.txt", "the tool's\n");
  tool(p.dir, "commit", "-qm", "the tool's commit", "--", "tool.txt");
  person(p.dir, "update-index", `--${flag}`, "edited.txt");
  return { ...p, head: person(p.dir, "rev-parse", "HEAD") };
}

for (const sub of [false, true]) {
  const where = sub ? "a folder of a larger repository" : "a whole repository";

  test(`a redo does nothing over an edit hidden with --assume-unchanged in a file the turn did not touch (${where})`, async (t) => {
    const { dir, base, head } = await hidden(sub, "assume-unchanged", t);
    await put(dir, "edited.txt", "a local setting\n");
    await assert.rejects(redo(dir, base), /not to look at/);
    assert.equal(person(dir, "rev-parse", "HEAD"), head);
    assert.equal(await read(join(dir, "edited.txt")), "a local setting\n");
    assert.match(person(dir, "ls-files", "-v", "edited.txt"), /^h /, "the flag stays");
  });

  test(`a redo does not bring back a file hidden with --assume-unchanged that the person deleted (${where})`, async (t) => {
    const { dir, base } = await hidden(sub, "assume-unchanged", t);
    await rm(join(dir, "edited.txt"));
    await assert.rejects(redo(dir, base), /not to look at/);
    assert.ok(!existsSync(join(dir, "edited.txt")));
  });

  test(`a redo does nothing over an edit hidden with --skip-worktree in a file that is written back afterwards (${where})`, async (t) => {
    const { dir, base, head } = await hidden(sub, "skip-worktree", t);
    await put(dir, "edited.txt", "a local setting\n");
    await assert.rejects(redo(dir, base, { also: ["edited.txt"] }), /not to look at/);
    assert.equal(person(dir, "rev-parse", "HEAD"), head);
    // A file that nothing writes over is left alone, as before.
    assert.ok((await redo(dir, base)) !== null);
    assert.equal(await read(join(dir, "edited.txt")), "a local setting\n");
  });

  test(`a redo keeps an edit of the same size saved in the second in which git wrote its index (${where})`, async (t) => {
    const { top, dir, base } = await project(sub, t);
    person(top, "config", "core.trustctime", "false");
    person(top, "config", "core.checkStat", "minimal");
    const second = new Date(2001, 0, 1);
    await utimes(join(dir, "edited.txt"), second, second);
    person(dir, "update-index", "--refresh");
    person(dir, "add", "edited.txt");
    await put(dir, "tool.txt", "the tool's\n");
    tool(dir, "commit", "-qm", "the tool's commit", "--", "tool.txt");
    // Same size, same time as git noted, and the index is of that second.
    await put(dir, "edited.txt", "mine\n");
    await utimes(join(dir, "edited.txt"), second, second);
    await utimes(join(top, ".git", "index"), second, second);
    const kept = await redo(dir, base);
    assert.ok(kept !== null);
    assert.equal(person(dir, "show", `${kept.ref}:./edited.txt`), "mine");
  });

  for (const [what, inner, commits] of [["with history", "a.txt/mine", true], ["without a commit, deeper down", "a.txt/deep/mine", false]] as const) {
    test(`a redo does nothing when a repository of the person's own stands inside a folder that is in the way, ${what} (${where})`, async (t) => {
      const { dir } = await project(sub, t);
      await put(dir, "a.txt", "a\n");
      person(dir, "add", "a.txt");
      person(dir, "commit", "-qm", "with a");
      const base = person(dir, "rev-parse", "HEAD");
      tool(dir, "rm", "-q", "a.txt");
      tool(dir, "commit", "-qm", "the tool removes a");
      const own = join(dir, ...inner.split("/"));
      await mkdir(own, { recursive: true });
      person(own, "init", "-q");
      await put(own, "work.txt", "work\n");
      if (commits) {
        person(own, "add", "work.txt");
        person(own, "commit", "-qm", "work");
      }
      await assert.rejects(redo(dir, base), /repository of its own/);
      assert.ok(existsSync(join(own, ".git", "HEAD")) && existsSync(join(own, "work.txt")));
    });
  }

  for (const [how, committed] of [["committed by the turn", true], ["only staged", false]] as const) {
    for (const at of ["a.txt", "deep/a.txt"]) {
      test(`a redo does nothing when the person's own repository stands where the file ${at} has to go and git has noted it as a link, ${how} (${where})`, async (t) => {
        const { dir } = await project(sub, t);
        await mkdir(join(dir, "deep"), { recursive: true });
        await put(dir, at, "a\n");
        person(dir, "add", at);
        person(dir, "commit", "-qm", "with a");
        const base = person(dir, "rev-parse", "HEAD");
        tool(dir, "rm", "-q", at);
        tool(dir, "commit", "-qm", "the tool removes a");
        const own = join(dir, ...at.split("/"));
        await mkdir(own, { recursive: true });
        person(own, "init", "-q");
        await put(own, "work.txt", "work\n");
        person(own, "add", "work.txt");
        person(own, "commit", "-qm", "work");
        await put(own, "loose.txt", "loose\n");
        tool(dir, "add", "-A", "--", ".");
        if (committed) tool(dir, "commit", "-qm", "KStack's commit of leftovers");
        assert.match(person(dir, "ls-files", "-s", "--", at), /^160000 /, "git noted a link");
        const head = person(dir, "rev-parse", "HEAD");
        await assert.rejects(redo(dir, base), /repository of its own/);
        assert.equal(person(dir, "rev-parse", "HEAD"), head);
        assert.ok(existsSync(join(own, ".git", "HEAD")));
        assert.equal(await read(join(own, "work.txt")), "work\n");
        assert.equal(await read(join(own, "loose.txt")), "loose\n");
      });
    }
  }

  // A named pipe stands for whatever git leaves out of a commit without a word.
  test(`a redo does nothing when it cannot show that it kept everything it would take away (${where})`, { skip: process.platform === "win32" }, async (t) => {
    const { dir } = await project(sub, t);
    await put(dir, "a.txt", "a\n");
    person(dir, "add", "a.txt");
    person(dir, "commit", "-qm", "with a");
    const base = person(dir, "rev-parse", "HEAD");
    tool(dir, "rm", "-q", "a.txt");
    tool(dir, "commit", "-qm", "the tool removes a");
    await mkdir(join(dir, "a.txt"));
    await put(dir, "a.txt/mine.txt", "mine\n");
    execFileSync("mkfifo", [join(dir, "a.txt", "pipe")]);
    const head = person(dir, "rev-parse", "HEAD");
    await assert.rejects(redo(dir, base), /cannot show that it kept.*a\.txt\/pipe/);
    assert.equal(person(dir, "rev-parse", "HEAD"), head);
    assert.ok(existsSync(join(dir, "a.txt", "pipe")));
    assert.equal(await read(join(dir, "a.txt", "mine.txt")), "mine\n");
  });

  test(`a redo goes on, and leaves it, where the person put a folder in place of a file the turn added (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    await put(dir, "new.txt", "new\n");
    tool(dir, "add", "new.txt");
    tool(dir, "commit", "-qm", "the tool adds a file");
    await rm(join(dir, "new.txt"));
    await mkdir(join(dir, "new.txt"));
    await put(dir, "new.txt/mine.txt", "mine\n");
    assert.ok((await redo(dir, base)) !== null);
    assert.equal(await read(join(dir, "new.txt", "mine.txt")), "mine\n");
  });

  // On Windows and a Mac both names are one file.
  test(`a redo goes back over a rename that changes only the case of a name (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    tool(dir, "mv", "-f", "tool.txt", "Tool.txt");
    tool(dir, "commit", "-qm", "the tool renames");
    assert.ok((await redo(dir, base)) !== null);
    assert.equal(await read(join(dir, "tool.txt")), "base\n");
  });

  test(`after a redo over a turn that changed the line ends, git shows no change and a CRLF edit comes back or the note says how (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    await put(dir, ".gitattributes", "*.txt text eol=crlf\n");
    await put(dir, "tool.txt", "the tool's\r\n");
    tool(dir, "add", ".gitattributes", "tool.txt");
    tool(dir, "commit", "-qm", "the tool's commit");
    const mine = "base\r\nmine\r\n";
    await put(dir, "edited.txt", mine);
    const kept = await redo(dir, base);
    assert.ok(kept !== null);
    assert.equal((await readFile(join(dir, "tool.txt"))).toString(), "base\n", "the line ends of the commit gone back to");
    assert.equal(person(dir, "status", "--porcelain", "--", "."), "");
    const note = keptNote(kept);
    bringBack(note);
    if ((await readFile(join(dir, "edited.txt"))).toString() === mine) return;
    assert.match(note, /line ends/);
    const exact = /`(git -C [^`]* cat-file blob [^`]*<file>[^`]*)`/.exec(note)?.[1];
    assert.ok(exact !== undefined, note);
    assert.equal(execSync(exact.replace("<file>", sub ? "pkg/edited.txt" : "edited.txt"), { encoding: "utf8", env: ENV }), mine);
  });

  test(`the note says that conflicts are likely and how to see a kept file as it was (${where})`, async (t) => {
    const { dir, base } = await project(sub, t);
    await put(dir, "edited.txt", "the person's edit\n");
    tool(dir, "commit", "-qam", "the tool's commit");
    const kept = await redo(dir, base);
    assert.ok(kept !== null);
    await put(dir, "edited.txt", "the turn, done again\n");
    tool(dir, "commit", "-qam", "again");
    const note = await keptNote(kept);
    assert.match(note, /conflicts are likely/);
    const line = /`(git -C [^`]* show [^`]*<file>[^`]*)`/.exec(note)?.[1];
    assert.ok(line !== undefined, note);
    const file = sub ? "pkg/edited.txt" : "edited.txt";
    assert.ok(note.includes(file), note);
    assert.equal(execSync(line.replace("<file>", file), { encoding: "utf8", env: ENV }), "the person's edit\n");
  });

  for (const [setting, attributes] of [["* text=auto", "* text=auto\n"], ["core.autocrlf", ""]] as const) {
    test(`a kept file comes back byte for byte, or the note says that line ends may differ and how to get the bytes (${setting}, ${where})`, async (t) => {
      const { top, dir } = await project(sub, t);
      if (attributes !== "") await put(dir, ".gitattributes", attributes);
      for (const f of ["crlf.txt", "mixed.txt", "lf.txt", "ends.txt"]) await put(dir, f, "one\ntwo\n");
      person(top, "add", "-A");
      person(top, "commit", "-qm", "text files");
      const base = person(top, "rev-parse", "HEAD");
      if (attributes === "") person(top, "config", "core.autocrlf", "true");
      await put(dir, "tool.txt", "the tool's\n");
      await put(dir, "new file.txt", "a\r\nb\n");
      tool(dir, "add", "tool.txt", "new file.txt");
      tool(dir, "commit", "-qm", "the tool's commit");
      // `ends.txt` differs in its line ends only.
      const mine = { "crlf.txt": "one\r\nmine\r\n", "mixed.txt": "one\r\nmine\nthree\r\n", "lf.txt": "one\nmine\n", "ends.txt": "one\r\ntwo\n" };
      for (const [f, bytes] of Object.entries(mine)) await put(dir, f, bytes);
      const kept = await redo(dir, base);
      assert.ok(kept !== null);
      const note = await keptNote(kept);
      bringBack(note);
      const exact = /`(git -C [^`]* cat-file blob [^`]*<file>[^`]*)`/.exec(note)?.[1];
      for (const [f, bytes] of Object.entries({ ...mine, "new file.txt": "a\r\nb\n" })) {
        if ((await readFile(join(dir, f)).then((b) => b.toString(), () => null)) === bytes) continue;
        assert.match(note, /line ends/, f);
        assert.ok(exact !== undefined, note);
        const path = sub ? `pkg/${f}` : f;
        assert.ok(note.includes(path), `${path} is named: ${note}`);
        assert.equal(execSync(exact.replace("<file>", path), { encoding: "utf8", env: ENV }), bytes, f);
      }
    });
  }
}
