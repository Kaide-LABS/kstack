// The actual-versus-declared check and the merge with abort (SW5 build plan, step 5). Real temporary git repositories: one main repository and one
// worktree per part, each on its own branch. No provider is called.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runCancelScope, runProcess } from "../util/exec.ts";
import { combineParts, mergeBranches, takeBackCutOffMerge, type CombinePart } from "./parts-combine.ts";
import type { WorktreeEntry } from "./worktree-registry.ts";

const GIT_TIMEOUT_MS = 120_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const OTHER_SHA = "1".repeat(40);

async function gitResult(cwd: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await gitResult(cwd, args);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

async function makeMain(): Promise<{ repoDir: string; rootDir: string; baseSha: string }> {
  const repoDir = await mkdtemp(join(tmpdir(), "osa-combine-repo-"));
  const rootDir = await mkdtemp(join(tmpdir(), "osa-combine-root-"));
  await git(repoDir, ["init", "--quiet", "-b", "main"]);
  await git(repoDir, ["config", "user.email", "test@example.com"]);
  await git(repoDir, ["config", "user.name", "Test"]);
  await writeFiles(repoDir, { ".gitignore": ".env\n", "README.md": "base\n", "src/old.ts": "export const old = 1;\n", "src/base.ts": "export const base = 1;\n" });
  await git(repoDir, ["add", "-A"]);
  await git(repoDir, ["commit", "--quiet", "-m", "base"]);
  return { repoDir, rootDir, baseSha: await git(repoDir, ["rev-parse", "HEAD"]) };
}

async function cleanup(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Writes files under `dir`; a null content removes the file. */
async function writeFiles(dir: string, files: Record<string, string | null>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    if (content === null) {
      await rm(full, { force: true });
      continue;
    }
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

/** One part: a worktree on its own branch from the base, with the given edits committed (and optional uncommitted edits after that). */
async function addPart(
  main: { repoDir: string; rootDir: string; baseSha: string },
  letter: string,
  declared: readonly string[],
  edits: { commit?: (dir: string) => Promise<void> | void; after?: (dir: string) => Promise<void> | void; stage?: boolean } = {},
): Promise<CombinePart> {
  const name = `p1-${letter.toLowerCase()}`;
  const path = join(main.rootDir, "worktrees", name);
  const branch = `osa/test/part-${name}`;
  await git(main.repoDir, ["worktree", "add", "-q", "-b", branch, path, main.baseSha]);
  await edits.commit?.(path);
  if (edits.stage !== false) await git(path, ["add", "-A"]);
  await git(path, ["commit", "--quiet", "--allow-empty", "-m", `part ${letter}`]);
  await edits.after?.(path);
  return { letter: letter as CombinePart["letter"], branch, worktreePath: path, declaredFiles: declared };
}

async function branchExists(repoDir: string, branch: string): Promise<boolean> {
  return (await gitResult(repoDir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).exitCode === 0;
}

async function mainState(repoDir: string): Promise<{ head: string; status: string; merging: boolean }> {
  const merging = (await gitResult(repoDir, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).exitCode === 0;
  return { head: await git(repoDir, ["rev-parse", "HEAD"]), status: await git(repoDir, ["status", "--porcelain"]), merging };
}

/** Writes and stages a file no part changed, as a merge would if it staged something unexpected. */
async function stageExtra(dir: string): Promise<void> {
  await writeFiles(dir, { "extra.txt": "extra\n" });
  await git(dir, ["add", "extra.txt"]);
}

/** Records a symlink (mode 120000) at `path` in the index. The link has no file on disk; its target is the blob text. */
async function stageSymlink(dir: string, path: string, target: string): Promise<void> {
  const blob = await runProcess({ command: "git", args: ["hash-object", "-w", "--stdin"], cwd: dir, stdin: target, timeoutMs: GIT_TIMEOUT_MS });
  if (blob.exitCode !== 0) throw new Error(`git hash-object failed: ${blob.stderr}`);
  await git(dir, ["update-index", "--add", "--cacheinfo", `120000,${blob.stdout.trim()},${path}`]);
}

function registryEntry(part: CombinePart, baseSha: string): WorktreeEntry {
  return {
    part: `p1-${part.letter.toLowerCase()}`,
    path: part.worktreePath,
    branch: part.branch,
    base_sha: baseSha,
    state: "created",
    reason: null,
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

test("every part's actual files inside its declared set: the merge proceeds and mergedFiles is the union", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n", "src/slug.test.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n", "src/clamp.test.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.test.ts", "src/clamp.ts", "src/slug.test.ts", "src/slug.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a successful merge is left in progress and uncommitted: MERGE_HEAD present, no new commit on the main branch", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, true);
    const state = await mainState(main.repoDir);
    assert.equal(state.head, main.baseSha);
    assert.equal(state.merging, true);
    assert.notEqual(state.status, "");
    assert.ok(existsSync(join(main.repoDir, "src", "slug.ts")));
    assert.ok(existsSync(join(main.repoDir, "src", "clamp.ts")));
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part that changed a file outside its declared set stops the combine: merge aborted, nothing merged, reason names the part and the file", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n", "src/other.ts": "x\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /src\/other\.ts/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.ok(existsSync(a.worktreePath) && existsSync(b.worktreePath), "every part's worktree is kept");
    assert.equal(await branchExists(main.repoDir, a.branch), true);
    assert.equal(await branchExists(main.repoDir, b.branch), true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("two parts whose declared files overlap stop before any merge", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Parts A and B overlap/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("conflicting edits to the same file: the merge is aborted and the main repository is clean afterwards", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["README.md"], { commit: (d) => writeFiles(d, { "README.md": "changed by a\n" }) });
    const b = await addPart(main, "B", ["README.md"], { commit: (d) => writeFiles(d, { "README.md": "changed by b\n" }) });
    const out = await mergeBranches(main.repoDir, main.baseSha, [a.branch, b.branch]);
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /README\.md/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.ok(existsSync(a.worktreePath) && existsSync(b.worktreePath), "every part's worktree is kept");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a declared folder that is a symlink in the commit stops the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["lib"], { commit: (d) => stageSymlink(d, "lib", "src"), stage: false });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /lib/);
    assert.match(out.reason, /symlink|junction/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part that renames a file shows both the old and the new path, so both must be declared", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/old.ts", "src/new.ts"], {
      commit: async (d) => {
        await git(d, ["mv", "src/old.ts", "src/new.ts"]);
      },
    });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.ts", "src/new.ts", "src/old.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a rename whose old path is not declared stops the combine and the reason names the old path", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/new.ts"], {
      commit: async (d) => {
        await git(d, ["mv", "src/old.ts", "src/new.ts"]);
      },
    });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /src\/old\.ts/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part with an uncommitted or untracked file stops the combine, because that work would not be merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }), after: (d) => writeFiles(d, { "src/slug.ts": "a again\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part that declares a manifest stops the combine before any merge", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["package.json"], { commit: (d) => writeFiles(d, { "package.json": "{}\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /package\.json/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a merge already in progress in the main repository is refused, and that merge is not aborted", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    assert.equal((await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] })).ok, true);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    assert.equal((await mainState(main.repoDir)).merging, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a dirty main repository (a modified file, a staged new file, an untracked file) refuses the combine, and its files are left as they were", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { "README.md": "edited by hand\n", "src/staged.ts": "staged\n", "notes.txt": "untracked\n" });
    await git(main.repoDir, ["add", "src/staged.ts"]);
    const before = await mainState(main.repoDir);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /main repository/);
    assert.deepEqual(await mainState(main.repoDir), before);
    assert.equal(await readFile(join(main.repoDir, "README.md"), "utf8"), "edited by hand\n");
    assert.equal(await readFile(join(main.repoDir, "src", "staged.ts"), "utf8"), "staged\n");
    assert.equal(await readFile(join(main.repoDir, "notes.txt"), "utf8"), "untracked\n");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a main repository whose HEAD is not the base refuses the combine, and nothing is merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await git(main.repoDir, ["commit", "--quiet", "--allow-empty", "-m", "moved on"]);
    const before = await mainState(main.repoDir);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /base/);
    assert.deepEqual(await mainState(main.repoDir), before);
    assert.equal(before.merging, false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part whose worktree HEAD is detached from its branch refuses the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await git(a.worktreePath, ["checkout", "--quiet", "--detach", main.baseSha]);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /branch/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.equal(await branchExists(main.repoDir, a.branch), true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part whose branch was rebased so that the base is not an ancestor refuses the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const unrelated = await git(main.repoDir, ["commit-tree", EMPTY_TREE, "-m", "unrelated history"]);
    await git(a.worktreePath, ["reset", "--quiet", "--hard", unrelated]);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /base/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a file the merge stages that no part changed is refused, and the merge is aborted", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts(
      { repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] },
      { afterMerge: async (dir) => stageExtra(dir) },
    );
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /extra\.txt/);
    assert.match(out.reason, /aborted/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a failed merge abort is reported as a failed abort, and the reason names the index lock left behind", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts(
      { repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] },
      {
        afterMerge: async (dir) => {
          await stageExtra(dir);
          await writeFile(join(dir, ".git", "index.lock"), "");
        },
      },
    );
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /extra\.txt/);
    assert.match(out.reason, /merge abort failed/);
    assert.match(out.reason, /index\.lock/);
    assert.doesNotMatch(out.reason, /The merge was aborted/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a cancel during the merge still aborts the merge and reports it: no MERGE_HEAD is left", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const controller = new AbortController();
    const out = await runCancelScope(controller.signal, () =>
      mergeBranches(main.repoDir, main.baseSha, [a.branch, b.branch], { afterMerge: () => controller.abort() }),
    );
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /cancel/);
    assert.match(out.reason, /The merge was aborted/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a three-part merge whose middle part conflicts is refused by git itself: no MERGE_HEAD, nothing is left, and the reason says so", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["README.md"], { commit: (d) => writeFiles(d, { "README.md": "changed by a\n" }) });
    const b = await addPart(main, "B", ["README.md"], { commit: (d) => writeFiles(d, { "README.md": "changed by b\n" }) });
    const c = await addPart(main, "C", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "c\n" }) });
    const out = await mergeBranches(main.repoDir, main.baseSha, [a.branch, b.branch, c.branch]);
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /^git merge failed: \S.*\. git restored the tree itself: no merge is in progress and nothing is left in the main repository\. Every part is kept\.$/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.ok(existsSync(a.worktreePath) && existsSync(b.worktreePath) && existsSync(c.worktreePath), "every part's worktree is kept");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a path with spaces and unicode is counted in the merged files", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["notes/naïve folder"], { commit: (d) => writeFiles(d, { "notes/naïve folder/a b.md": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["notes/naïve folder/a b.md", "src/clamp.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a plain file deletion inside a declared set is counted in the merged files", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/old.ts"], { commit: (d) => writeFiles(d, { "src/old.ts": null }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.ts", "src/old.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a deep subfolder under a declared folder is counted in the merged files", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src"], { commit: (d) => writeFiles(d, { "src/a/b/c/deep.ts": "a\n" }) });
    const b = await addPart(main, "B", ["lib/clamp.ts"], { commit: (d) => writeFiles(d, { "lib/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["lib/clamp.ts", "src/a/b/c/deep.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a committed symlink (mode 120000) under a declared folder is refused, and the link is not merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["lib"], { commit: (d) => stageSymlink(d, "lib/link.ts", "src/x.ts"), stage: false });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /lib\/link\.ts/);
    assert.match(out.reason, /symlink/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("untracked files only under .osa in the main repository do not stop the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { ".osa/runs/x/worktrees.json": "[]\n", ".osa/runs/x/parts.json": "[]\n" });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.ts", "src/slug.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a modified tracked file outside .osa in the main repository refuses the combine, and nothing is merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { "README.md": "edited by hand\n" });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /main repository/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "M README.md", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("an untracked file outside .osa in the main repository refuses the combine, and nothing is merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { "notes.txt": "untracked\n" });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /main repository/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "?? notes.txt", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a staged new file in the main repository refuses the combine, and the file stays staged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { "src/staged.ts": "staged\n" });
    await git(main.repoDir, ["add", "src/staged.ts"]);
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /main repository/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "A  src/staged.ts", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("mergeBranches itself refuses a dirty main repository, so it cannot be called past the check", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { "notes.txt": "untracked\n" });
    const out = await mergeBranches(main.repoDir, main.baseSha, [a.branch, b.branch]);
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /main repository/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "?? notes.txt", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part with untracked files only under .osa passes its checks", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], {
      commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }),
      after: (d) => writeFiles(d, { ".osa/runs/p1/run.lock": "1\n", ".osa/runs/p1/handoff/x.json": "{}\n" }),
    });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.ts", "src/slug.ts"] });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part with an untracked file in src stops the combine, because that work would not be merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], {
      commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }),
      after: (d) => writeFiles(d, { "src/new.ts": "untracked\n" }),
    });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /untracked/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a declared folder that is a real junction on disk stops the combine, and the link is not followed", async (t) => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["lib"]);
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    try {
      await symlink(join(a.worktreePath, "src"), join(a.worktreePath, "lib"), "junction");
    } catch (err) {
      t.skip(`this OS would not create a junction here: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /lib/);
    assert.match(out.reason, /symlink or junction/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part that commits a file the main repository ignores is refused, and the local ignored copy is left as it was", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", [".env"], {
      commit: async (d) => {
        await writeFiles(d, { ".env": "PART=1\n" });
        await git(d, ["add", "-f", ".env"]);
      },
    });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    await writeFiles(main.repoDir, { ".env": "local secret\n" });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /\.env/);
    assert.equal(await readFile(join(main.repoDir, ".env"), "utf8"), "local secret\n");
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part's changed file that the merge does not stage is refused, and the merge is aborted", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts(
      { repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] },
      {
        afterMerge: async (dir) => {
          await git(dir, ["reset", "-q", "--", "src/clamp.ts"]);
          await rm(join(dir, "src", "clamp.ts"), { force: true });
        },
      },
    );
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /does not stage src\/clamp\.ts/);
    assert.match(out.reason, /aborted/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a cancel during the staged-files check is not reported as a clean merge: the merge is aborted and the cancel is the reason", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const controller = new AbortController();
    const out = await runCancelScope(controller.signal, () =>
      combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] }, { beforeStagedCheck: () => controller.abort() }),
    );
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /cancelled/);
    assert.match(out.reason, /The merge was aborted/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a branch that moves after the check is merged at the checked commit: its new commit is not merged", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts(
      { repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] },
      {
        afterChecks: async () => {
          await writeFiles(b.worktreePath, { "src/sneaky.ts": "unchecked\n" });
          await git(b.worktreePath, ["add", "-A"]);
          await git(b.worktreePath, ["commit", "--quiet", "-m", "sneaky"]);
        },
      },
    );
    assert.deepEqual(out, { ok: true, mergedFiles: ["src/clamp.ts", "src/slug.ts"] });
    assert.equal(existsSync(join(main.repoDir, "src", "sneaky.ts")), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("two parts with the same letter are refused before anything runs", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, { ...b, letter: "A" }] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /twice/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.ok(existsSync(a.worktreePath) && existsSync(b.worktreePath), "every part's worktree is kept");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("when the registry is given, a part with no registry entry refuses the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b], registry: [registryEntry(a, main.baseSha)] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part B/);
    assert.match(out.reason, /registry/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("when the registry is given, a part whose registry base differs from the base refuses the combine", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts"], { commit: (d) => writeFiles(d, { "src/slug.ts": "a\n" }) });
    const b = await addPart(main, "B", ["src/clamp.ts"], { commit: (d) => writeFiles(d, { "src/clamp.ts": "b\n" }) });
    const out = await combineParts({
      repoDir: main.repoDir,
      baseSha: main.baseSha,
      parts: [a, b],
      registry: [registryEntry(a, OTHER_SHA), registryEntry(b, main.baseSha)],
    });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A/);
    assert.match(out.reason, /base/);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

/** Two parts merged and not committed, as a KStack that was killed there leaves them. One part changes a file, adds one and deletes one. */
async function cutOffMerge(): Promise<{ main: Awaited<ReturnType<typeof makeMain>>; parts: CombinePart[] }> {
  const main = await makeMain();
  const a = await addPart(main, "A", ["src/a.ts", "src/base.ts", "src/old.ts"], { commit: (dir) => writeFiles(dir, { "src/a.ts": "a\n", "src/base.ts": "changed\n", "src/old.ts": null }) });
  const b = await addPart(main, "B", ["src/b.ts"], { commit: (dir) => writeFiles(dir, { "src/b.ts": "b\n" }) });
  assert.equal((await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] })).ok, true);
  assert.equal((await mainState(main.repoDir)).merging, true);
  return { main, parts: [a, b] };
}

test("a merge of the parts that a kill left uncommitted is taken back, and the parts merge again", async () => {
  const { main, parts } = await cutOffMerge();
  try {
    assert.equal(await takeBackCutOffMerge(main.repoDir, main.baseSha, parts.map((p) => p.branch)), null);
    assert.deepEqual(await mainState(main.repoDir), { head: main.baseSha, status: "", merging: false });
    assert.equal((await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts })).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

const TOUCHED: readonly (readonly [string, RegExp, (dir: string) => Promise<unknown>])[] = [
  ["a person changed a file since", /files were changed since it began/, (dir) => writeFiles(dir, { "src/a.ts": "mine\n" })],
  ["a person staged a file of their own", /changes that no part made/, stageExtra],
  ["a person changed and staged a part's file", /changes that no part made/, async (dir) => writeFiles(dir, { "src/a.ts": "mine\n" }).then(() => git(dir, ["add", "src/a.ts"]))],
  ["it is a merge of something else", /not one of this phase's parts/, async (dir) => {
    await git(dir, ["merge", "--abort"]);
    await git(dir, ["merge", "--no-ff", "--no-commit", "osa/test/part-p1-a"]);
  }],
];
for (const [what, why, touch] of TOUCHED) {
  test(`a merge in progress is left as it is, with the reason, when ${what}`, async () => {
    const { main, parts } = await cutOffMerge();
    try {
      await touch(main.repoDir);
      const before = await mainState(main.repoDir);
      const said = await takeBackCutOffMerge(main.repoDir, main.baseSha, parts.map((p) => p.branch));
      assert.match(said ?? "", why);
      assert.match(said ?? "", /left as it is/);
      assert.deepEqual(await mainState(main.repoDir), before);
    } finally {
      await cleanup(main.repoDir, main.rootDir);
    }
  });
}
