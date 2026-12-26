// Implements PHASE_1_SPEC.md §1.6 -- git.test.ts
//
// Direct coverage for the two primitives today's live-run bug chain turned on: `blobContentAt`, the
// commit-based content primitive `src/dispatch/record.ts` reconciles `artifacts_read` through, and
// `resetHard`, which `src/dispatch/run-loop.ts` uses to rewind the repository to the last
// known-good commit before dispatching a continuity retry. Every fixture is a real git repository
// in the test's temp dir, built via the sanctioned `runProcess` (this file never imports
// node:child_process directly -- only src/util/exec.ts may). The other primitives in `git.ts` are
// exercised by `continuity.test.ts` and `commits.test.ts`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ForeignCommitsError, InternalError } from "../domain/errors.ts";
import { afterApproval, runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { discardResumeSnapshot, restoreResumeSnapshot, takeResumeSnapshot } from "../dispatch/resume-snapshot.ts";
import { blobContentAt, blobOidAt, changedPaths, changedPathsNoRenames, commitPaths, commitSummaries, resetHard, resetSoft, revParse, stageAllAndCommit, uncommittedPaths } from "./git.ts";

const GIT_TIMEOUT_MS = 120_000;

async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const result = await afterApproval(() => runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS }));
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed (exit ${String(result.exitCode)}): ${result.stderr}`);
  }
  return result.stdout;
}

async function initRepo(dir: string): Promise<void> {
  await git(dir, ["init", "--quiet", "-b", "main"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "user.name", "Test"]);
  // Pinned so the byte-for-byte assertions below do not depend on the host's global git config:
  // with `core.autocrlf=true` git would rewrite line endings between the working tree and the
  // object store, and a disk-vs-blob hash comparison would then be testing the host, not this code.
  await git(dir, ["config", "core.autocrlf", "false"]);
}

async function commitFile(dir: string, relPath: string, content: string, message: string): Promise<string> {
  await writeFile(`${dir}/${relPath}`, content, "utf8");
  await git(dir, ["add", relPath]);
  await git(dir, ["commit", "--quiet", "-m", message]);
  return (await git(dir, ["rev-parse", "HEAD"])).trim();
}

async function freshRepo(): Promise<string> {
  const dir = await mkdtemp(`${tmpdir()}/osa-git-test-`);
  await initRepo(dir);
  return dir;
}

test("blobContentAt returns a path's content exactly as it existed at the given commit", async () => {
  const dir = await freshRepo();
  try {
    const v0 = "export const answer = 41;\n";
    const v1 = "export const answer = 42;\n// corrected\n";
    const commit0 = await commitFile(dir, "answer.mjs", v0, "v0");
    const commit1 = await commitFile(dir, "answer.mjs", v1, "v1");

    assert.equal(await blobContentAt(dir, commit0, "answer.mjs"), v0);
    assert.equal(await blobContentAt(dir, commit1, "answer.mjs"), v1);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("blobContentAt reads the historical version even after the working tree has moved on", async () => {
  const dir = await freshRepo();
  try {
    const v0 = "line one\nline two\n";
    const commit0 = await commitFile(dir, "notes.md", v0, "v0");

    // The exact live-run shape: the file is edited *after* the commit whose content we want.
    await writeFile(`${dir}/notes.md`, "line one\nline two\nline three (added later)\n", "utf8");

    assert.equal(await blobContentAt(dir, commit0, "notes.md"), v0);
    assert.notEqual(await sha256File(`${dir}/notes.md`), sha256String(v0));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("blobContentAt returns null for a path that did not exist at that commit", async () => {
  const dir = await freshRepo();
  try {
    const commit0 = await commitFile(dir, "first.txt", "first\n", "first");
    const commit1 = await commitFile(dir, "second.txt", "second\n", "second");

    // Absent at commit0 (it is created by commit1), present at commit1 -- the `null` return is the
    // same absent signal `blobOidAt` uses, which is what `reconcileHandoffRecord` drops entries on.
    assert.equal(await blobOidAt(dir, commit0, "second.txt"), null);
    assert.equal(await blobContentAt(dir, commit0, "second.txt"), null);
    assert.equal(await blobContentAt(dir, commit1, "second.txt"), "second\n");

    // A path that never existed in the repository at all.
    assert.equal(await blobContentAt(dir, commit1, "never-existed.txt"), null);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("blobContentAt is byte-for-byte faithful: no added newline, no EOL rewriting, non-ASCII preserved", async () => {
  const dir = await freshRepo();
  try {
    // Deliberately awkward: no trailing newline, an embedded CRLF, a tab, and non-ASCII text --
    // exactly the content shapes a `git show`-based or newline-normalising implementation corrupts.
    const content = "no-trailing-newline\r\n\tindented — café 日本語";
    const commit0 = await commitFile(dir, "awkward.txt", content, "awkward");

    const fromCommit = await blobContentAt(dir, commit0, "awkward.txt");
    assert.equal(fromCommit, content);
    assert.notEqual(fromCommit, `${content}\n`);

    // The load-bearing property for reconciliation: hashing the commit-based content with
    // `sha256String` yields exactly the hash `sha256File` computes over the same bytes on disk.
    assert.equal(sha256String(fromCommit as string), await sha256File(`${dir}/awkward.txt`));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("blobContentAt returns an empty string (not null) for a file that is empty at that commit", async () => {
  const dir = await freshRepo();
  try {
    const commit0 = await commitFile(dir, "empty.txt", "", "empty");
    // `""` and `null` mean different things here: present-but-empty must not be dropped as absent.
    assert.equal(await blobContentAt(dir, commit0, "empty.txt"), "");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("resetHard rewinds the branch ref, the index and the working tree, discarding later commits and staged/unstaged edits", async () => {
  const dir = await freshRepo();
  try {
    const good = await commitFile(dir, "kept.txt", "good\n", "good");
    await commitFile(dir, "kept.txt", "clobbered\n", "bad edit");
    await commitFile(dir, "added-by-bad.txt", "bad\n", "bad addition");
    // Plus residue of the other two kinds: an unstaged edit and a staged-but-uncommitted new file.
    await writeFile(`${dir}/kept.txt`, "dirty working tree\n", "utf8");
    await writeFile(`${dir}/staged.txt`, "staged\n", "utf8");
    await git(dir, ["add", "staged.txt"]);
    // And one genuinely untracked file, standing in for a run's own `.osa/` bookkeeping.
    await writeFile(`${dir}/untracked.txt`, "untracked\n", "utf8");

    await resetHard(dir, good);

    assert.equal((await git(dir, ["rev-parse", "HEAD"])).trim(), good);
    assert.equal(await readFile(`${dir}/kept.txt`, "utf8"), "good\n");
    // A file introduced only by a discarded commit is gone from the working tree, not merely
    // untracked -- `--hard` resets tracked content on both sides of the move.
    await assert.rejects(() => readFile(`${dir}/added-by-bad.txt`, "utf8"));
    // Index and working tree both match HEAD again: nothing staged, nothing modified.
    assert.equal((await git(dir, ["status", "--porcelain", "--untracked-files=no"])).trim(), "");
    // ...but `--hard` is not `git clean`: a file git never tracked survives untouched, which is
    // what keeps a run's `.osa/` bookkeeping (deliberately never committed) intact across a
    // retry rewind.
    assert.equal(await readFile(`${dir}/untracked.txt`, "utf8"), "untracked\n");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("no reset takes a commit off the branch that KStack did not make, also when its own lie above and below", async () => {
  const dir = await freshRepo();
  try {
    const good = await commitFile(dir, "kept.txt", "good\n", "good");
    await commitFile(dir, "kept.txt", "a tool's\n", "a tool");
    await writeFile(`${dir}/mine.txt`, "mine\n", "utf8");
    // By hand: neither KStack nor a tool it started calls git here.
    for (const args of [["add", "mine.txt"], ["commit", "-q", "-m", "the person's commit"]]) execFileSync("git", args, { cwd: dir });
    const head = await commitFile(dir, "kept.txt", "a tool's again\n", "a tool again");
    await writeFile(`${dir}/kept.txt`, "not committed\n", "utf8");
    for (const reset of [resetHard, resetSoft]) await assert.rejects(reset(dir, good), (e: unknown) => e instanceof ForeignCommitsError && /KStack did not make came onto the branch: [0-9a-f]+ the person's commit\. /.test(e.message));
    assert.equal(await revParse(dir, "HEAD"), head);
    assert.equal(await readFile(`${dir}/kept.txt`, "utf8"), "not committed\n", "nothing was changed");
    const own = await commitPaths(dir, "a note from before the approval", [await writeFile(`${dir}/note.md`, "note\n").then(() => "note.md")]);
    assert.equal(await revParse(dir, "HEAD"), own);
    await resetHard(dir, `${head}~1`);
    assert.equal(await readFile(`${dir}/mine.txt`, "utf8"), "mine\n", "a tool's commit on top of it can still be taken back");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a person's commit does not become KStack's because KStack, or a tool it started, moves to it", async () => {
  const dir = await freshRepo();
  try {
    const good = await commitFile(dir, "kept.txt", "good\n", "good");
    await writeFile(`${dir}/mine.txt`, "mine\n", "utf8");
    for (const args of [["add", "mine.txt"], ["commit", "-q", "-m", "the person's commit"]]) execFileSync("git", args, { cwd: dir });
    // Each of these writes the commit into git's log, under the mark, and none of them made it.
    await git(dir, ["checkout", "--quiet", "-b", "other"]);
    await git(dir, ["reset", "--quiet", "--soft", "HEAD"]);
    await afterApproval(() => resetSoft(dir, "HEAD"));
    await commitFile(dir, "kept.txt", "a tool's\n", "a tool");
    await assert.rejects(resetHard(dir, good), (e: unknown) => e instanceof ForeignCommitsError && /did not make came onto the branch: [0-9a-f]+ the person's commit\. /.test(e.message));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("resetHard throws InternalError for a rev that does not resolve, rather than silently leaving HEAD where it was", async () => {
  const dir = await freshRepo();
  try {
    const only = await commitFile(dir, "only.txt", "only\n", "only");
    await assert.rejects(
      () => resetHard(dir, "0".repeat(40)),
      (err: unknown) => {
        assert.ok(err instanceof InternalError);
        return true;
      },
    );
    assert.equal((await git(dir, ["rev-parse", "HEAD"])).trim(), only);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("blobContentAt throws InternalError when the path resolves to a non-blob (a directory/tree)", async () => {
  const dir = await freshRepo();
  try {
    await mkdir(`${dir}/sub`, { recursive: true });
    await writeFile(`${dir}/sub/inner.txt`, "inner\n", "utf8");
    await git(dir, ["add", "sub/inner.txt"]);
    await git(dir, ["commit", "--quiet", "-m", "add subdir"]);
    const commit0 = (await git(dir, ["rev-parse", "HEAD"])).trim();

    // `sub` resolves to a tree, so the absent signal must NOT be used -- this is an unexpected
    // condition, mirroring `sha256File`'s EISDIR raising rather than reporting "missing".
    assert.notEqual(await blobOidAt(dir, commit0, "sub"), null);
    await assert.rejects(
      () => blobContentAt(dir, commit0, "sub"),
      (err: unknown) => {
        assert.ok(err instanceof InternalError);
        return true;
      },
    );
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a resume snapshot changes nothing, and after a hard reset brings back edits, deletions and new files byte for byte (autocrlf, .gitattributes)", async () => {
  const dir = await freshRepo();
  try {
    await git(dir, ["config", "core.autocrlf", "true"]);
    await writeFile(`${dir}/.gitignore`, "*.log\n", "utf8");
    await writeFile(`${dir}/.gitattributes`, "*.crlf text eol=crlf\n*.lf text eol=lf\n", "utf8");
    await git(dir, ["add", ".gitignore", ".gitattributes"]);
    await commitFile(dir, "kept.txt", "kept\n", "kept");
    await commitFile(dir, "edited.txt", "v1\n", "edited");
    await commitFile(dir, "rule.crlf", "rule\n", "rule");
    const base = await commitFile(dir, "deleted.txt", "deleted\n", "deleted");
    assert.deepStrictEqual(await uncommittedPaths(dir, [".osa"]), [], "a clean tree has nothing to keep");
    assert.equal(await takeResumeSnapshot(dir, "run", 7), null);

    const kept: Record<string, Buffer> = {
      "edited.txt": Buffer.from("v2, uncommitted, LF\n"),
      "rule.crlf": Buffer.from("LF although the rule says crlf\n"),
      "new.lf": Buffer.from("CRLF although the rule says lf\r\n"),
      "new [1] \u00e9.txt": Buffer.from("loose \u00e9, LF\n"),
      "staged.txt": Buffer.from("staged, LF\n"),
      "windows.txt": Buffer.from("crlf\r\n"),
      "blob.bin": Buffer.from([0, 255, 13, 10, 10, 13]),
    };
    for (const [f, bytes] of Object.entries(kept)) await writeFile(`${dir}/${f}`, bytes);
    await rm(`${dir}/deleted.txt`);
    await git(dir, ["add", "staged.txt"]);
    await writeFile(`${dir}/build.log`, "ignored\n", "utf8");
    await mkdir(`${dir}/.osa`, { recursive: true });
    await writeFile(`${dir}/.osa/rec.json`, "{}\n", "utf8");
    const statusBefore = await git(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);

    const snapshot = await takeResumeSnapshot(dir, "run", 7);
    assert.ok(snapshot !== null);
    assert.equal(snapshot.base, base);
    assert.equal((await git(dir, ["rev-parse", "HEAD"])).trim(), base);
    assert.equal(await git(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]), statusBefore, "HEAD, index and files unchanged");
    assert.deepStrictEqual(
      snapshot.paths.map((p) => [p.path, p.deleted]).sort(),
      [...Object.keys(kept).map((f) => [f, false]), ["deleted.txt", true]].sort(),
      "no ignored file, no .osa/, the deletion recorded",
    );
    const manifest = JSON.parse(await readFile(`${snapshot.dir}/manifest.json`, "utf8")) as { base: string; how_to_restore: string };
    assert.equal(manifest.base, base);
    assert.match(manifest.how_to_restore, /copy each file under files\//);

    // What a failed attempt would do: commit over everything with a plain `git add -A`, then the hard reset back to where the snapshot was taken.
    for (const f of Object.keys(kept)) await writeFile(`${dir}/${f}`, "failed attempt\n", "utf8");
    await writeFile(`${dir}/deleted.txt`, "back again\n", "utf8");
    await writeFile(`${dir}/kept.txt`, "changed by the failed attempt\n", "utf8");
    await git(dir, ["add", "-A", "--", ".", ":(exclude).osa/rec.json"]);
    assert.equal(await git(dir, ["ls-files", "--", ".osa/runs"]), "", "the snapshot's own .gitignore keeps it out of an agent's git add -A");
    await git(dir, ["commit", "--quiet", "-m", "failed attempt"]);
    await resetHard(dir, base);
    await assert.rejects(readFile(`${dir}/new [1] \u00e9.txt`), "the reset removed the loose file the failed attempt had committed");

    await restoreResumeSnapshot(dir, snapshot);
    assert.equal((await git(dir, ["rev-parse", "HEAD"])).trim(), base);
    for (const [f, bytes] of Object.entries(kept)) assert.deepStrictEqual(await readFile(`${dir}/${f}`), bytes, f);
    await assert.rejects(readFile(`${dir}/deleted.txt`, "utf8"));
    assert.equal((await readFile(`${dir}/kept.txt`, "utf8")).replace(/\r\n/g, "\n"), "kept\n");
    assert.equal(await readFile(`${dir}/build.log`, "utf8"), "ignored\n");
    assert.equal(await readFile(`${dir}/.osa/rec.json`, "utf8"), "{}\n");
    assert.equal(await git(dir, ["diff", "--cached", "--name-only"]), "", "the index is left at HEAD: the restored work is uncommitted");
    await discardResumeSnapshot(snapshot);
    await assert.rejects(readFile(`${snapshot.dir}/manifest.json`));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a resume snapshot skips a nested repository and submodules (listed in the manifest), and its restore never deletes or rewrites them", async () => {
  const dir = await freshRepo();
  try {
    const upstream = await freshRepo();
    await commitFile(upstream, "u.txt", "u1\n", "u1");
    await git(dir, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "sm"]);
    await git(dir, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", upstream, "gone"]);
    await git(dir, ["commit", "--quiet", "-m", "two submodules"]);
    const base = (await git(dir, ["rev-parse", "HEAD"])).trim();
    await rm(upstream, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

    // The cut-off turn: a new nested repository with a commit, a commit inside one submodule, the other submodule deleted, one loose file.
    await mkdir(`${dir}/nested`);
    await initRepo(`${dir}/nested`);
    await commitFile(`${dir}/nested`, "n.txt", "nested\n", "n1");
    await git(`${dir}/sm`, ["config", "user.email", "test@example.com"]);
    await git(`${dir}/sm`, ["config", "user.name", "Test"]);
    const smCommit = await commitFile(`${dir}/sm`, "u.txt", "u2 by the cut-off turn\n", "u2");
    await rm(`${dir}/gone`, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await writeFile(`${dir}/loose.txt`, "loose\n", "utf8");

    const snapshot = await takeResumeSnapshot(dir, "run", 5);
    assert.ok(snapshot !== null);
    assert.deepStrictEqual(snapshot.paths.map((p) => p.path), ["loose.txt"]);
    assert.deepStrictEqual([...snapshot.skipped].sort(), ["gone", "nested", "sm"]);
    const manifest = JSON.parse(await readFile(`${snapshot.dir}/manifest.json`, "utf8")) as { skipped: { path: string; reason: string }[] };
    assert.deepStrictEqual(manifest.skipped.map((s) => s.path).sort(), ["gone", "nested", "sm"]);
    assert.match(manifest.skipped[0]?.reason ?? "", /nested git repository or submodule/);

    await git(dir, ["add", "-A"]);
    await git(dir, ["commit", "--quiet", "-m", "failed attempt"]);
    await resetHard(dir, base);
    await restoreResumeSnapshot(dir, snapshot);

    assert.equal(await readFile(`${dir}/loose.txt`, "utf8"), "loose\n");
    assert.equal(await readFile(`${dir}/nested/n.txt`, "utf8"), "nested\n", "the nested repository is left as it was");
    assert.equal((await git(`${dir}/nested`, ["log", "--format=%s"])).trim(), "n1");
    assert.equal((await git(`${dir}/sm`, ["rev-parse", "HEAD"])).trim(), smCommit, "the submodule keeps the cut-off turn's commit");
    assert.equal(await readFile(`${dir}/sm/u.txt`, "utf8"), "u2 by the cut-off turn\n");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a resume snapshot that cannot be put back throws an error naming where the files are and how to get them back", async () => {
  const dir = await freshRepo();
  try {
    const base = await commitFile(dir, "kept.txt", "kept\n", "kept");
    await writeFile(`${dir}/loose.txt`, "loose\n", "utf8");
    const snapshot = await takeResumeSnapshot(dir, "run", 3);
    assert.ok(snapshot !== null);
    await rm(`${snapshot.dir}/files/loose.txt`);
    await assert.rejects(restoreResumeSnapshot(dir, snapshot), (err: unknown) => {
      assert.ok(err instanceof InternalError);
      assert.ok(err.message.includes(`${snapshot.dir}/files`), err.message);
      assert.ok(err.message.includes(`${snapshot.dir}/manifest.json`), err.message);
      assert.ok(err.message.includes(base), err.message);
      assert.match(err.message, /copy each file under files\/ to the same path in the project.s folder/);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("changedPathsNoRenames lists both sides of a rename, where changedPaths lists only the new name", async () => {
  const dir = await mkdtemp(`${tmpdir()}/osa-git-rename-`);
  try {
    await git(dir, ["init", "--quiet", "-b", "main"]);
    await git(dir, ["config", "user.email", "test@example.com"]);
    await git(dir, ["config", "user.name", "Test"]);
    await writeFile(`${dir}/x.ts`, "export const x = 1;\n", "utf8");
    await git(dir, ["add", "x.ts"]);
    await git(dir, ["commit", "--quiet", "-m", "add x"]);
    const from = await revParse(dir, "HEAD");
    await git(dir, ["mv", "x.ts", "SPEC.md"]);
    await git(dir, ["commit", "--quiet", "-m", "rename"]);
    const to = await revParse(dir, "HEAD");
    assert.deepEqual(await changedPaths(dir, from, to), ["SPEC.md"]);
    assert.deepEqual([...(await changedPathsNoRenames(dir, from, to))].sort(), ["SPEC.md", "x.ts"]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("commitSummaries gives each commit's abbreviated id and subject in order, and throws InternalError for an unknown commit", async () => {
  const dir = await freshRepo();
  try {
    const first = await commitFile(dir, "a.txt", "a\n", "first subject");
    const second = await commitFile(dir, "b.txt", "b\n", "second subject\n\nbody line that is not part of the subject");
    const summaries = await commitSummaries(dir, [first, second]);
    assert.deepStrictEqual(
      summaries.map((c) => c.subject),
      ["first subject", "second subject"],
    );
    assert.ok(first.startsWith(summaries[0]?.id ?? "?") && (summaries[0]?.id.length ?? 0) < first.length);
    assert.ok(second.startsWith(summaries[1]?.id ?? "?"));
    await assert.rejects(commitSummaries(dir, ["f".repeat(40)]), (err: unknown) => err instanceof InternalError);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("commitPaths refuses any path under .osa and commits nothing, so OSA's own .osa/ files never enter history", async () => {
  const dir = await freshRepo();
  try {
    const head = await commitFile(dir, "seed.txt", "seed\n", "seed");
    await mkdir(`${dir}/.osa/memory`, { recursive: true });
    await writeFile(`${dir}/.osa/memory/decisions.md`, "- a fact\n", "utf8");
    for (const bad of [".osa", ".osa/", ".osa/memory", ".osa/memory/decisions.md", "./.osa/memory/decisions.md", ".osa\memory\decisions.md"]) {
      await assert.rejects(commitPaths(dir, "chore: must not happen", [bad]), (err: unknown) => err instanceof InternalError, bad);
    }
    assert.equal(await revParse(dir, "HEAD"), head, "no commit was made");
    assert.equal(await git(dir, ["ls-files", "--", ".osa"]), "", "nothing under .osa is tracked");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("stageAllAndCommit never commits a path under .osa, even when the caller passes no exclusion", async () => {
  const dir = await freshRepo();
  try {
    const head = await commitFile(dir, "seed.txt", "seed\n", "seed");
    await mkdir(`${dir}/.osa/memory`, { recursive: true });
    await writeFile(`${dir}/.osa/memory/decisions.md`, "- a fact\n", "utf8");
    await writeFile(`${dir}/work.txt`, "real work\n", "utf8");
    const oid = await stageAllAndCommit(dir, "chore: capture leftovers");
    assert.notEqual(oid, head);
    assert.equal(await git(dir, ["ls-tree", "-r", "--name-only", "HEAD"]), "seed.txt\nwork.txt\n", "only the real work is committed");
    assert.equal(await git(dir, ["ls-files", "--", ".osa"]), "", "nothing under .osa is tracked");
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
