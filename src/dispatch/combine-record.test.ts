// The combine commit, the combine record, its seal and its continuity checks (SW5 build plan, step 6). Real temporary git repositories: a main repository, one
// worktree per part on its own branch, and handoff records written in the real schema. No provider is called.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { readHandoffRecord, writeHandoffRecord } from "../domain/relay.ts";
import { runProcess } from "../util/exec.ts";
import { combineHashPath, combinePath, handoffPath, partCopyDir } from "../util/paths.ts";
import { checkCommitNeutrality } from "../verify/commits.ts";
import { verifyContinuation } from "../verify/continuity.ts";
import { changedPaths, commitsBetween, revParse } from "../verify/git.ts";
import { afterApproval } from "../util/exec.ts";
import { combineParts, type CombinePart } from "./parts-combine.ts";
import { partName, type PartLetter } from "./parts-index.ts";
import { reconcileHandoffRecord } from "./record.ts";
import {
  commitCombine,
  copyPartRecords,
  neutralCommitProblem,
  restoreCombineSidecar,
  sealCombineSeed,
  verifyCombineRecord,
  writeCombineRecord,
  type CombineRecordPart,
  type CombineVerifyInput,
  type VerifiedCombineRecord,
} from "./combine-record.ts";

const GIT_TIMEOUT_MS = 120_000;
const OSA_RUN = "0b1c2d3e-4f50-4617-8293-a4b5c6d7e8f9";
const RUN = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const OTHER_RUN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const RUN_A = "11111111-1111-4111-8111-111111111111";
const RUN_B = "22222222-2222-4222-8222-222222222222";
const RUN_C = "33333333-3333-4333-8333-333333333333";
const PHASE = 1;
const SPEC = { path: "PHASE_1_SPEC.md", sha256: "1".repeat(64) };
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LARGER_THAN_LIMIT = 64 * 1024 * 1024 + 1;

interface Main {
  repoDir: string;
  rootDir: string;
  baseSha: string;
}

type Content = string | Buffer;
type Part = CombinePart & CombineRecordPart;

async function gitResult(cwd: string, args: readonly string[]) {
  return runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await gitResult(cwd, args);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function hashOf(content: Content): string {
  return createHash("sha256").update(content).digest("hex");
}

async function writeFiles(dir: string, files: Record<string, Content>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, content);
  }
}

async function makeMain(): Promise<Main> {
  const repoDir = await mkdtemp(join(tmpdir(), "osa-cr-repo-"));
  const rootDir = await mkdtemp(join(tmpdir(), "osa-cr-root-"));
  await git(repoDir, ["init", "--quiet", "-b", "main"]);
  await git(repoDir, ["config", "user.email", "test@example.com"]);
  await git(repoDir, ["config", "user.name", "Test"]);
  await writeFiles(repoDir, { "README.md": "base\n", "src/base.ts": "export const base = 1;\n" });
  await git(repoDir, ["add", "-A"]);
  await git(repoDir, ["commit", "--quiet", "-m", "base"]);
  return { repoDir, rootDir, baseSha: await git(repoDir, ["rev-parse", "HEAD"]) };
}

async function cleanup(...dirs: string[]): Promise<void> {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** One part: a worktree on its own branch from the base, with `files` committed in it (no commit when there are no files). */
async function addPart(main: Main, letter: PartLetter, declared: readonly string[], phaseRunId: string, files: Record<string, Content>): Promise<Part> {
  const name = `p${String(PHASE)}-${letter.toLowerCase()}`;
  const path = join(main.rootDir, "worktrees", name);
  const branch = `osa/test/part-${name}`;
  await git(main.repoDir, ["worktree", "add", "-q", "-b", branch, path, main.baseSha]);
  if (Object.keys(files).length > 0) {
    await writeFiles(path, files);
    await git(path, ["add", "-A"]);
    await git(path, ["commit", "--quiet", "-m", `part ${letter}`]);
  }
  return { letter, branch, worktreePath: path, declaredFiles: declared, phaseRunId };
}

async function commitInPart(part: Part, files: Record<string, Content>): Promise<void> {
  await writeFiles(part.worktreePath, files);
  await git(part.worktreePath, ["add", "--", ...Object.keys(files)]);
  await git(part.worktreePath, ["commit", "--quiet", "-m", "part edit"]);
}

async function removeInPart(part: Part, path: string): Promise<void> {
  await git(part.worktreePath, ["rm", "-q", "--", path]);
  await git(part.worktreePath, ["commit", "--quiet", "-m", "part delete"]);
}

async function renameInPart(part: Part, from: string, to: string): Promise<void> {
  await git(part.worktreePath, ["mv", from, to]);
  await git(part.worktreePath, ["commit", "--quiet", "-m", "part rename"]);
}

async function chmodInPart(part: Part, path: string): Promise<void> {
  // With core.fileMode on (Linux, macOS) the file on disk must carry the bit too, or git sees the file as modified.
  await chmod(join(part.worktreePath, path), 0o755);
  await git(part.worktreePath, ["update-index", "--chmod=+x", "--", path]);
  await git(part.worktreePath, ["commit", "--quiet", "-m", "part chmod"]);
}

async function tipOf(part: Part): Promise<string> {
  return git(part.worktreePath, ["rev-parse", "HEAD"]);
}

function refsOf(files: Record<string, Content>): FileRef[] {
  return Object.entries(files).map(([path, content]) => ({ path, sha256: hashOf(content) }));
}

/** Writes one builder record for `part` at `turn`, in the real schema, under the part's worktree. */
async function attest(part: Part, turn: number, headBefore: string, written: readonly FileRef[], spec: FileRef = SPEC, status: "completed" | "blocked" = "completed"): Promise<void> {
  const headAfter = await tipOf(part);
  const record: HandoffRecord = {
    schema_version: 1,
    run_id: part.phaseRunId,
    phase: PHASE,
    turn_index: turn,
    role: "executor",
    provider: "claude-code",
    model_tier: "high-volume-low-effort",
    started_at: "2026-08-16T10:00:00Z",
    completed_at: `2026-08-16T10:0${String(turn + 1)}:00Z`,
    repo: { branch: part.branch, head_before: headBefore, head_after: headAfter, commits: [headAfter] },
    spec_ref: spec,
    artifacts_read: [],
    artifacts_written: [...written],
    status,
    work_done: `Part ${part.letter} turn ${String(turn)}.`,
    next_steps: [],
    open_questions: [],
    halt: null,
  };
  await writeHandoffRecord(handoffPath(part.worktreePath, part.phaseRunId, PHASE, turn, "executor", "claude-code"), record);
}

async function combineAndCommit(main: Main, parts: readonly Part[]): Promise<string> {
  const merged = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts });
  if (!merged.ok) throw new Error(merged.reason);
  const done = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: parts.map((p) => p.letter), mergedFiles: merged.mergedFiles });
  if (!done.ok) throw new Error(done.reason);
  return done.commit;
}

async function writeCombined(main: Main, commit: string, parts: readonly Part[]) {
  const result = await writeCombineRecord({
    repoDir: main.repoDir,
    osaRunId: OSA_RUN,
    runId: RUN,
    phase: PHASE,
    turnIndex: 2,
    baseSha: main.baseSha,
    mergeSha: commit,
    parts,
  });
  if (!result.ok) throw new Error(result.reason);
  return result;
}

function verifyInput(main: Main, record: HandoffRecord, expectedRunId = RUN): CombineVerifyInput {
  return { repoDir: main.repoDir, osaRunId: OSA_RUN, record, expectedRunId, baseSha: main.baseSha };
}

async function resealSidecar(main: Main, record: HandoffRecord): Promise<void> {
  const path = combinePath(main.repoDir, OSA_RUN, record.phase);
  await writeHandoffRecord(path, record);
  await writeFile(combineHashPath(main.repoDir, OSA_RUN, record.phase), `${hashOf(await readFile(path))}\n`);
}

async function stagedNames(main: Main): Promise<string[]> {
  const text = await git(main.repoDir, ["diff", "--cached", "--name-only", "HEAD"]);
  return text === "" ? [] : text.split(/\r?\n/);
}

async function installHook(main: Main, name: string, lines: readonly string[]): Promise<void> {
  await writeFiles(join(main.repoDir, ".git", "hooks"), { [name]: `${lines.join("\n")}\n` });
  // git runs a hook only when it is executable (needed on Linux; harmless on Windows).
  await chmod(join(main.repoDir, ".git", "hooks", name), 0o755);
}

const A_FILES = { "src/slug.ts": "export const slug = 1;\n", "src/slug.test.ts": "test slug\n" };
const B_FILES = { "src/clamp.ts": "export const clamp = 1;\n", "src/clamp.test.ts": "test clamp\n" };
const C_FILES = { "src/round.ts": "export const round = 1;\n", "src/round.test.ts": "test round\n" };

/** Two parts built and attested, merged (merge left in progress). */
async function mergedMain(): Promise<{ main: Main; a: Part; b: Part; mergedFiles: readonly string[] }> {
  const main = await makeMain();
  const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
  const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
  await attest(a, 0, main.baseSha, refsOf(A_FILES));
  await attest(b, 0, main.baseSha, refsOf(B_FILES));
  const combined = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
  if (!combined.ok) throw new Error(combined.reason);
  return { main, a, b, mergedFiles: combined.mergedFiles };
}

/** The same, committed: the merge commit and the combine record written for it. */
async function combinedMain(): Promise<{ main: Main; a: Part; b: Part; commit: string }> {
  const { main, a, b, mergedFiles } = await mergedMain();
  const done = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles });
  if (!done.ok) throw new Error(done.reason);
  return { main, a, b, commit: done.commit };
}

test("commitCombine commits the merge with two parents, a neutral message, and nothing under .osa", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    await writeFiles(main.repoDir, { ".osa/runs/x/stray.json": "{}\n" });
    const done = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles });
    if (!done.ok) throw new Error(done.reason);
    const commit = done.commit;
    assert.equal(commit, await revParse(main.repoDir, "HEAD"));
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", "HEAD"])).split(/\s+/).slice(1);
    assert.equal(parents.length, 3, "git's merge of two parts made from the base has three parents: the base and both part tips");
    assert.equal(parents[0], main.baseSha);
    assert.deepEqual((await checkCommitNeutrality(main.repoDir, [commit])).offenders, []);
    assert.deepEqual((await changedPaths(main.repoDir, main.baseSha, commit)).filter((p) => p.startsWith(".osa")), []);
    assert.equal(existsSync(join(main.repoDir, ".osa", "runs", "x", "stray.json")), true, "the untracked .osa file is left alone");
    assert.equal(existsSync(join(main.repoDir, ".git", "MERGE_HEAD")), false, "the merge is no longer in progress");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine refuses when no merge is in progress, and changes nothing (only the MERGE_HEAD check can refuse)", async () => {
  const main = await makeMain();
  try {
    await writeFiles(main.repoDir, { "src/base.ts": "export const base = 2;\n" });
    await git(main.repoDir, ["add", "src/base.ts"]);
    const out = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A"], mergedFiles: ["src/base.ts"] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /No merge is in progress/);
    assert.equal(await revParse(main.repoDir, "HEAD"), main.baseSha);
    assert.deepEqual(await stagedNames(main), ["src/base.ts"], "the staged file is left as it was");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine refuses an unrelated staged file, keeps the merge in progress, and commits nothing", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    await writeFiles(main.repoDir, { "extra.txt": "extra\n" });
    await git(main.repoDir, ["add", "extra.txt"]);
    const out = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /extra\.txt/);
    assert.equal(await revParse(main.repoDir, "HEAD"), main.baseSha);
    assert.equal(existsSync(join(main.repoDir, ".git", "MERGE_HEAD")), true, "the merge is left for the person");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine refuses a staged file under .osa even when it is listed as merged", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    await writeFiles(main.repoDir, { ".osa/runs/x/forced.json": "{}\n" });
    await git(main.repoDir, ["add", "-f", ".osa/runs/x/forced.json"]);
    const out = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles: [...mergedFiles, ".osa/runs/x/forced.json"] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /\.osa/);
    assert.equal(await revParse(main.repoDir, "HEAD"), main.baseSha);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine refuses a merged file that is not staged, and commits nothing", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    const out = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles: [...mergedFiles, "src/ghost.ts"] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /not staged: src\/ghost\.ts/);
    assert.equal(await revParse(main.repoDir, "HEAD"), main.baseSha);
    assert.equal(existsSync(join(main.repoDir, ".git", "MERGE_HEAD")), true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine with every part empty: no merge is made, so it refuses and changes nothing", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", [], RUN_A, {});
    const b = await addPart(main, "B", [], RUN_B, {});
    const merged = await combineParts({ repoDir: main.repoDir, baseSha: main.baseSha, parts: [a, b] });
    assert.equal(merged.ok, true, merged.ok ? "" : merged.reason);
    if (!merged.ok) return;
    assert.deepEqual(merged.mergedFiles, []);
    const out = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles: [] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /No merge is in progress/);
    assert.equal(await revParse(main.repoDir, "HEAD"), main.baseSha);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine: a pre-commit hook that changes the merge is reported with the commit id, and nothing is reset", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    await installHook(main, "pre-commit", ["#!/bin/sh", 'echo "// formatted" >> src/slug.ts', "git add src/slug.ts", ""]);
    const out = await afterApproval(() => commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles }));
    assert.equal(out.ok, false);
    if (out.ok) return;
    const commit = await revParse(main.repoDir, "HEAD");
    assert.notEqual(commit, main.baseSha, "the commit exists and is kept");
    assert.match(out.reason, new RegExp(`was committed as ${commit}`));
    assert.match(out.reason, /Nothing was reset or amended/);
    assert.equal(existsSync(join(main.repoDir, ".git", "MERGE_HEAD")), false, "git has finished the merge");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("commitCombine: a commit-msg hook that adds an attribution trailer is reported with the commit id, and nothing is amended", async () => {
  const { main, mergedFiles } = await mergedMain();
  try {
    await installHook(main, "commit-msg", ["#!/bin/sh", 'printf "\\nCo-Authored-By: Claude <noreply@example.com>\\n" >> "$1"', ""]);
    const out = await afterApproval(() => commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles }));
    assert.equal(out.ok, false);
    if (out.ok) return;
    const commit = await revParse(main.repoDir, "HEAD");
    assert.notEqual(commit, main.baseSha);
    assert.match(out.reason, new RegExp(`was committed as ${commit}`));
    assert.match(out.reason, /attribution/);
    assert.match(out.reason, /Nothing was reset or amended/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a two-part union is written as a combine record that verifies against the merge", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const out = await writeCombined(main, commit, [a, b]);
    assert.equal(out.path, combinePath(main.repoDir, OSA_RUN, PHASE));
    assert.equal(existsSync(combineHashPath(main.repoDir, OSA_RUN, PHASE)), true, "the sidecar is written beside the record");
    assert.deepEqual(out.warnings, []);
    assert.deepEqual(
      out.record.artifacts_written.map((f) => f.path),
      ["src/clamp.test.ts", "src/clamp.ts", "src/slug.test.ts", "src/slug.ts"],
    );
    assert.equal(out.record.repo.head_before, main.baseSha);
    assert.equal(out.record.repo.head_after, commit);
    assert.deepEqual(await readHandoffRecord(out.path), out.record, "the written record reads back in the same schema");
    assert.deepEqual(await verifyCombineRecord(verifyInput(main, out.record)), {
      ok: true,
      reason: "",
      missing: [],
      mismatched: [],
      unattested: [],
      unexpected: [],
      duplicated: [],
    });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a fix turn that edits a file without listing it is attested by the tip's content, and a stale attested hash is not a failure", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const afterTurnZero = await tipOf(a);
    await commitInPart(a, { "src/slug.ts": "export const slug = 2;\n", "src/slug.test.ts": "test slug, fixed\n" });
    await attest(a, 1, afterTurnZero, []);
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record, warnings } = await writeCombined(main, commit, [a, b]);
    assert.deepEqual(warnings, []);
    const slug = record.artifacts_written.find((f) => f.path === "src/slug.ts");
    const test_ = record.artifacts_written.find((f) => f.path === "src/slug.test.ts");
    assert.equal(slug?.sha256, hashOf("export const slug = 2;\n"), "the attested hash is the tip's, not turn 0's");
    assert.equal(test_?.sha256, hashOf("test slug, fixed\n"));
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("an attested path that the part never changed is a warning in the result, and is not refused or recorded", async () => {
  const main = await makeMain();
  try {
    const ghost = { "src/ghost.ts": "never written\n" };
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts", "src/ghost.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, [...refsOf(A_FILES), ...refsOf(ghost)]);
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record, warnings } = await writeCombined(main, commit, [a, b]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /src\/ghost\.ts/);
    assert.equal(record.artifacts_written.some((f) => f.path === "src/ghost.ts"), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a file the fallback commit produced without being declared (a lockfile) is attested from git and the record verifies", async () => {
  const main = await makeMain();
  try {
    const lock = { "package-lock.json": '{"lockfileVersion": 3}\n' };
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, { ...A_FILES, ...lock });
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    await git(main.repoDir, ["merge", "--no-ff", "--no-commit", a.branch, b.branch]);
    const staged = await stagedNames(main);
    assert.equal(staged.includes("package-lock.json"), true);
    const done = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles: staged });
    if (!done.ok) throw new Error(done.reason);
    const { record, warnings } = await writeCombined(main, done.commit, [a, b]);
    assert.deepEqual(warnings, []);
    assert.equal(record.artifacts_written.find((f) => f.path === "package-lock.json")?.sha256, hashOf(lock["package-lock.json"]));
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a symlink entry (mode 120000) in a part is refused when writing, and the record is not written", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const target = join(main.rootDir, "link-target.txt");
    await writeFile(target, "src/slug.ts");
    const blob = await git(a.worktreePath, ["hash-object", "-w", target]);
    await git(a.worktreePath, ["update-index", "--add", "--cacheinfo", `120000,${blob},src/link.ts`]);
    await git(a.worktreePath, ["commit", "--quiet", "-m", "symlink entry"]);
    await git(main.repoDir, ["merge", "--no-ff", "--no-commit", a.branch, b.branch]);
    const done = await commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles: await stagedNames(main) });
    if (!done.ok) throw new Error(done.reason);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: done.commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /src\/link\.ts is a symlink \(mode 120000\)/);
    assert.equal(existsSync(combinePath(main.repoDir, OSA_RUN, PHASE)), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a file the merge changed that no part's diff contains is refused as unattested, naming the path", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record } = await writeCombined(main, commit, [a, b]);
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", commit])).split(/\s+/).slice(1);
    const extraBlob = join(main.rootDir, "extra.txt");
    await writeFile(extraBlob, "extra\n");
    const blob = await git(main.repoDir, ["hash-object", "-w", extraBlob]);
    await git(main.repoDir, ["update-index", "--add", "--cacheinfo", `100644,${blob},src/extra.ts`]);
    const tree = await git(main.repoDir, ["write-tree"]);
    const forgedMerge = await git(main.repoDir, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "forged"]);
    const forgedRecord: HandoffRecord = {
      ...record,
      repo: { ...record.repo, head_after: forgedMerge, commits: [...(await commitsBetween(main.repoDir, main.baseSha, forgedMerge))] },
    };
    const verdict = await verifyCombineRecord(verifyInput(main, forgedRecord));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.unattested, ["src/extra.ts"]);
    assert.match(verdict.reason, /Changed by the merge but attested by no part: src\/extra\.ts/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a file that exists at the base and that a part deletes is attested by its absence from the merge, and is not an artifact", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/base.ts", "src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const c0 = await tipOf(a);
    await removeInPart(a, "src/base.ts");
    await attest(a, 1, c0, []);
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    assert.equal(existsSync(join(main.repoDir, "src", "base.ts")), false, "the merge deletes the file");
    const { record, warnings } = await writeCombined(main, commit, [a, b]);
    assert.deepEqual(warnings, []);
    assert.equal(record.artifacts_written.some((f) => f.path === "src/base.ts"), false);
    assert.equal(record.artifacts_written.some((f) => f.path === "src/slug.ts"), true);
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a deletion that the merge did not make is refused, naming the path", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/base.ts", "src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const c0 = await tipOf(a);
    await removeInPart(a, "src/base.ts");
    await attest(a, 1, c0, []);
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record } = await writeCombined(main, commit, [a, b]);
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", commit])).split(/\s+/).slice(1);
    const restoredBlob = join(main.rootDir, "base.ts");
    await writeFile(restoredBlob, "export const base = 1;\n");
    const blob = await git(main.repoDir, ["hash-object", "-w", restoredBlob]);
    await git(main.repoDir, ["update-index", "--add", "--cacheinfo", `100644,${blob},src/base.ts`]);
    const tree = await git(main.repoDir, ["write-tree"]);
    const restored = await git(main.repoDir, ["commit-tree", tree, ...parents.flatMap((p) => ["-p", p]), "-m", "restores the deleted file"]);
    const forged: HandoffRecord = { ...record, repo: { ...record.repo, head_after: restored, commits: [...(await commitsBetween(main.repoDir, main.baseSha, restored))] } };
    const bad = await verifyCombineRecord(verifyInput(main, forged));
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.mismatched, ["src/base.ts"]);
    assert.match(bad.reason, /src\/base\.ts/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a rename is attested by its new path, and the old path is absent from the merge", async () => {
  const main = await makeMain();
  try {
    const declared = ["src/slug.ts", "src/slug2.ts", "src/slug.test.ts"];
    const a = await addPart(main, "A", declared, RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const c0 = await tipOf(a);
    await renameInPart(a, "src/slug.ts", "src/slug2.ts");
    await attest(a, 1, c0, refsOf({ "src/slug2.ts": A_FILES["src/slug.ts"] }));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record } = await writeCombined(main, commit, [a, b]);
    assert.deepEqual(
      record.artifacts_written.map((f) => f.path),
      ["src/clamp.test.ts", "src/clamp.ts", "src/slug.test.ts", "src/slug2.ts"],
    );
    assert.equal(existsSync(join(main.repoDir, "src", "slug.ts")), false, "the old path is gone from the merge");
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("an executable-bit-only change is attested with the file's hash, and the mode is checked at the merge", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    await chmodInPart(b, "src/clamp.ts");
    const commit = await combineAndCommit(main, [a, b]);
    assert.match(await git(main.repoDir, ["ls-tree", commit, "src/clamp.ts"]), /^100755 /);
    const { record } = await writeCombined(main, commit, [a, b]);
    assert.equal(record.artifacts_written.find((f) => f.path === "src/clamp.ts")?.sha256, hashOf(B_FILES["src/clamp.ts"]));
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a binary file with bytes that are not valid UTF-8 is hashed as raw bytes and verifies", async () => {
  const main = await makeMain();
  try {
    const logo = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28, 0x0d, 0x0a]);
    const files = { "src/logo.png": logo, "src/slug.test.ts": "test slug\n" };
    const a = await addPart(main, "A", ["src/logo.png", "src/slug.test.ts"], RUN_A, files);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(files));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record } = await writeCombined(main, commit, [a, b]);
    assert.equal(record.artifacts_written.find((f) => f.path === "src/logo.png")?.sha256, hashOf(logo));
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a blob larger than 64 MB is refused with the reason, and no record is written", async () => {
  const main = await makeMain();
  try {
    const big = Buffer.alloc(LARGER_THAN_LIMIT);
    const a = await addPart(main, "A", ["src/big.bin", "src/slug.test.ts"], RUN_A, { "src/big.bin": big, "src/slug.test.ts": "t\n" });
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf({ "src/big.bin": big, "src/slug.test.ts": "t\n" }));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /larger than 64 MB/);
    assert.equal(existsSync(combinePath(main.repoDir, OSA_RUN, PHASE)), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("three parts make an octopus merge with four parents, and the record verifies", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    const c = await addPart(main, "C", ["src/round.ts", "src/round.test.ts"], RUN_C, C_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    await attest(c, 0, main.baseSha, refsOf(C_FILES));
    const commit = await combineAndCommit(main, [a, b, c]);
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", commit])).split(/\s+/).slice(1);
    assert.equal(parents.length, 4);
    const { record } = await writeCombined(main, commit, [a, b, c]);
    assert.equal(record.artifacts_written.length, 6);
    assert.deepEqual(await verifyCombineRecord(verifyInput(main, record)), {
      ok: true,
      reason: "",
      missing: [],
      mismatched: [],
      unattested: [],
      unexpected: [],
      duplicated: [],
    });
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("one part makes a merge with two parents, and its record verifies", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const commit = await combineAndCommit(main, [a]);
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", commit])).split(/\s+/).slice(1);
    assert.equal(parents.length, 2);
    const { record } = await writeCombined(main, commit, [a]);
    assert.equal(record.artifacts_written.length, 2);
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part with no changes is dropped from the parents, and the record still verifies", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", [], RUN_B, {});
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const parents = (await git(main.repoDir, ["rev-list", "--parents", "-n", "1", commit])).split(/\s+/).slice(1);
    assert.deepEqual(parents, [main.baseSha, await tipOf(a)]);
    const { record } = await writeCombined(main, commit, [a, b]);
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a turn whose commit was rewound out of the part's history attests nothing", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await git(a.worktreePath, ["reset", "--hard", "--quiet", main.baseSha]);
    const rewritten = { "src/slug.ts": "export const slug = 9;\n", "src/slug.test.ts": "test slug, rewritten\n" };
    await commitInPart(a, rewritten);
    await attest(a, 1, main.baseSha, refsOf(rewritten));
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const { record, warnings } = await writeCombined(main, commit, [a, b]);
    assert.deepEqual(warnings, []);
    assert.equal(record.artifacts_written.find((f) => f.path === "src/slug.ts")?.sha256, hashOf(rewritten["src/slug.ts"]));
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a part with commits but no handoff record of its own is refused, and no record is written", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(b, 0, main.baseSha, refsOf(B_FILES));
    const commit = await combineAndCommit(main, [a, b]);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part A has no handoff records/);
    assert.equal(existsSync(combinePath(main.repoDir, OSA_RUN, PHASE)), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("parts whose records name different specs are refused, and no record is written", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, refsOf(B_FILES), { path: SPEC.path, sha256: "2".repeat(64) });
    const commit = await combineAndCommit(main, [a, b]);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /same phase spec/);
    assert.equal(existsSync(combinePath(main.repoDir, OSA_RUN, PHASE)), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a path attested by two parts is refused when writing, naming both parts, and no record is written", async () => {
  const main = await makeMain();
  try {
    const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
    const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
    await attest(a, 0, main.baseSha, refsOf(A_FILES));
    await attest(b, 0, main.baseSha, [...refsOf(B_FILES), { path: "src/slug.ts", sha256: hashOf(A_FILES["src/slug.ts"]) }]);
    const commit = await combineAndCommit(main, [a, b]);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /src\/slug\.ts/);
    assert.match(out.reason, /Part A and Part B/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a record that repeats one attested path is refused when verifying, and the duplicate is the only problem", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const slug = record.artifacts_written.find((f) => f.path === "src/slug.ts");
    if (slug === undefined) throw new Error("src/slug.ts is not attested");
    const repeated: HandoffRecord = { ...record, artifacts_written: [...record.artifacts_written, slug] };
    const verdict = await verifyCombineRecord(verifyInput(main, repeated));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.duplicated, ["src/slug.ts"]);
    assert.deepEqual(verdict.missing, []);
    assert.deepEqual(verdict.mismatched, []);
    assert.deepEqual(verdict.unattested, []);
    assert.deepEqual(verdict.unexpected, []);
    assert.match(verdict.reason, /Attested by more than one part: src\/slug\.ts/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("writeCombineRecord never overwrites an existing combine record", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { path } = await writeCombined(main, commit, [a, b]);
    const before = await readFile(path, "utf8");
    const again = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(again.ok, false);
    if (again.ok) return;
    assert.match(again.reason, /already exists/);
    assert.equal(await readFile(path, "utf8"), before);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a combine record from another run is refused, even when its commits are valid and its sidecar matches", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const foreign: HandoffRecord = { ...record, run_id: OTHER_RUN };
    await resealSidecar(main, foreign);
    const verdict = await verifyCombineRecord(verifyInput(main, foreign, RUN));
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /belongs to run/);
    assert.match(verdict.reason, new RegExp(OTHER_RUN));
    assert.deepEqual(verdict.missing, []);
    assert.deepEqual(verdict.mismatched, []);
    assert.deepEqual(verdict.unattested, []);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a hash that differs from the merge, naming the path", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tampered: HandoffRecord = {
      ...record,
      artifacts_written: record.artifacts_written.map((f) => (f.path === "src/slug.ts" ? { ...f, sha256: hashOf("not the merged content") } : f)),
    };
    const verdict = await verifyCombineRecord(verifyInput(main, tampered));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.mismatched, ["src/slug.ts"]);
    assert.match(verdict.reason, /src\/slug\.ts/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses an attested file that is missing from the merge, naming the path", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tampered: HandoffRecord = { ...record, artifacts_written: [...record.artifacts_written, { path: "src/ghost.ts", sha256: hashOf("x") }] };
    const verdict = await verifyCombineRecord(verifyInput(main, tampered));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.missing, ["src/ghost.ts"]);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses an attested file that exists in the merge but that no part changed, as unexpected", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tampered: HandoffRecord = { ...record, artifacts_written: [...record.artifacts_written, { path: "README.md", sha256: hashOf("base\n") }] };
    const verdict = await verifyCombineRecord(verifyInput(main, tampered));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.unexpected, ["README.md"]);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a file the merge changed that no part attested, naming the path", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tampered: HandoffRecord = { ...record, artifacts_written: record.artifacts_written.filter((f) => f.path !== "src/clamp.test.ts") };
    const verdict = await verifyCombineRecord(verifyInput(main, tampered));
    assert.equal(verdict.ok, false);
    assert.deepEqual(verdict.unattested, ["src/clamp.test.ts"]);
    assert.match(verdict.reason, /src\/clamp\.test\.ts/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a record whose head_before is not the base the caller passes", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tipA = await tipOf(a);
    const verdict = await verifyCombineRecord(verifyInput(main, { ...record, repo: { ...record.repo, head_before: tipA } }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /head_before/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a record whose commits are not the merge's own commits", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const verdict = await verifyCombineRecord(verifyInput(main, { ...record, repo: { ...record.repo, commits: [commit] } }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /commits/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a head_after that is not a merge commit", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const tipA = await tipOf(a);
    const verdict = await verifyCombineRecord(verifyInput(main, { ...record, repo: { ...record.repo, head_after: tipA } }));
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /is not a merge commit/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyCombineRecord refuses a base that is not in the merge's history", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const unrelated = await git(main.repoDir, ["commit-tree", EMPTY_TREE, "-m", "unrelated"]);
    const verdict = await verifyCombineRecord({
      ...verifyInput(main, { ...record, repo: { ...record.repo, head_before: unrelated } }),
      baseSha: unrelated,
    });
    assert.equal(verdict.ok, false);
    assert.match(verdict.reason, /is not in the history of/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a combine record edited on disk without its sidecar being rewritten is refused, and so is one whose sidecar is missing", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record, path } = await writeCombined(main, commit, [a, b]);
    const edited: HandoffRecord = {
      ...record,
      artifacts_written: record.artifacts_written.map((f) => (f.path === "src/slug.ts" ? { ...f, sha256: hashOf("edited") } : f)),
    };
    await writeHandoffRecord(path, edited);
    const onDisk = await verifyCombineRecord(verifyInput(main, edited));
    assert.equal(onDisk.ok, false);
    assert.match(onDisk.reason, /sidecar/);

    await writeHandoffRecord(path, record);
    assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true, "the original record and its sidecar still verify");
    await rm(combineHashPath(main.repoDir, OSA_RUN, PHASE));
    const noSidecar = await verifyCombineRecord(verifyInput(main, record));
    assert.equal(noSidecar.ok, false);
    assert.match(noSidecar.reason, /sidecar/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("the combine record, its sidecar and the part copies are never inside a phase handoff folder", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    await writeCombined(main, commit, [a, b]);
    const copies = await copyPartRecords({ repoDir: main.repoDir, osaRunId: OSA_RUN, phase: PHASE, parts: [a, b] });
    assert.equal(copies.ok, true);
    const paths = [
      combinePath(main.repoDir, OSA_RUN, PHASE),
      combineHashPath(main.repoDir, OSA_RUN, PHASE),
      partCopyDir(main.repoDir, OSA_RUN, partName(PHASE, "A"), PHASE),
      partCopyDir(main.repoDir, OSA_RUN, partName(PHASE, "B"), PHASE),
    ];
    for (const path of paths) {
      assert.equal(/[\\/]runs[\\/][^\\/]+[\\/]handoff[\\/]/.test(path), false, `${path} is not under any run's handoff folder`);
      for (const phaseRunId of [RUN, RUN_A, RUN_B]) {
        assert.equal(path.includes(`runs/${phaseRunId}/`) || path.includes(`runs\\${phaseRunId}\\`), false, `${path} is not under phase run ${phaseRunId}`);
      }
    }
    assert.equal(existsSync(join(partCopyDir(main.repoDir, OSA_RUN, partName(PHASE, "A"), PHASE), "000-executor-claude-code.json")), true);
    assert.equal(existsSync(handoffPath(main.repoDir, RUN_A, PHASE, 0, "executor", "claude-code")), false, "no copy is written under the phase run's handoff folder");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("copyPartRecords copies each part's records to its part folder, skips identical copies, and refuses to overwrite a different one", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    await writeCombined(main, commit, [a, b]);
    const first = await copyPartRecords({ repoDir: main.repoDir, osaRunId: OSA_RUN, phase: PHASE, parts: [a, b] });
    assert.equal(first.ok, true);
    if (!first.ok) return;
    assert.equal(first.copied.length, 2);
    const target = join(partCopyDir(main.repoDir, OSA_RUN, partName(PHASE, "A"), PHASE), "000-executor-claude-code.json");
    assert.equal(existsSync(target), true);
    assert.equal(existsSync(a.worktreePath), true, "no worktree is removed");
    const again = await copyPartRecords({ repoDir: main.repoDir, osaRunId: OSA_RUN, phase: PHASE, parts: [a, b] });
    assert.deepEqual(again, { ok: true, copied: [] });
    await writeFile(target, '{"changed":true}\n');
    const clash = await copyPartRecords({ repoDir: main.repoDir, osaRunId: OSA_RUN, phase: PHASE, parts: [a, b] });
    assert.equal(clash.ok, false);
    if (clash.ok) return;
    assert.match(clash.reason, /already exists with different content/);
    assert.equal(await readFile(target, "utf8"), '{"changed":true}\n', "the differing copy is not overwritten");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("sealCombineSeed returns a verified record for a good record, and refuses a tampered one and another run's", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const sealed = await sealCombineSeed(verifyInput(main, record));
    if (!sealed.ok) throw new Error(sealed.reason);
    const verified: VerifiedCombineRecord = sealed.record;
    assert.deepEqual(verified, record);

    const tampered: HandoffRecord = { ...record, artifacts_written: record.artifacts_written.map((f) => ({ ...f, sha256: hashOf("x") })) };
    const badHash = await sealCombineSeed(verifyInput(main, tampered));
    assert.equal(badHash.ok, false);

    const badRun = await sealCombineSeed(verifyInput(main, record, OTHER_RUN));
    assert.equal(badRun.ok, false);
    if (badRun.ok) return;
    assert.match(badRun.reason, /belongs to run/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a plain combine record is not a VerifiedCombineRecord: only sealCombineSeed's value carries the brand", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record } = await writeCombined(main, commit, [a, b]);
    const plain: HandoffRecord = record;
    // Only tsc enforces the brand: the @ts-expect-error below is a compile-time check, and at run time this test only asserts that the value exists.
    // @ts-expect-error a plain HandoffRecord lacks the VerifiedCombineRecord brand
    const notVerified: VerifiedCombineRecord = plain;
    assert.ok(notVerified);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a reviewer record built through reconcileHandoffRecord reads the merge's content, and the reviewer's turn is CONTINUED", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record: combine } = await writeCombined(main, commit, [a, b]);
    await writeFiles(main.repoDir, { "review.txt": "reviewed\n" });
    await git(main.repoDir, ["add", "review.txt"]);
    await git(main.repoDir, ["commit", "--quiet", "-m", "review"]);
    const draft: HandoffRecord = {
      ...combine,
      run_id: RUN,
      turn_index: 3,
      role: "reviewer",
      started_at: "2026-08-16T11:00:00Z",
      completed_at: "2026-08-16T11:05:00Z",
      artifacts_read: combine.artifacts_written.map((f) => ({ path: f.path, sha256: "0".repeat(64) })),
      artifacts_written: [],
      status: "completed",
      work_done: "Reviewed the merge.",
      next_steps: [],
      open_questions: [],
      halt: null,
    };
    const reviewer = await reconcileHandoffRecord(main.repoDir, draft, { headBefore: commit, branch: "main", specRef: SPEC });
    assert.deepEqual(
      reviewer.artifacts_read.map((f) => f.sha256),
      combine.artifacts_written.map((f) => f.sha256),
      "the reviewer's reads are the merge's hashes, not the agent's placeholder",
    );
    const verdict = await verifyContinuation(main.repoDir, combine, reviewer);
    assert.equal(verdict.verdict, "CONTINUED", verdict.failedCheckIds.join(", "));
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyContinuation: the reviewer's turn that follows the combine record is CONTINUED", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record: combine } = await writeCombined(main, commit, [a, b]);
    await writeFiles(main.repoDir, { "review.txt": "reviewed\n" });
    await git(main.repoDir, ["add", "review.txt"]);
    await git(main.repoDir, ["commit", "--quiet", "-m", "review"]);
    const reviewed = await revParse(main.repoDir, "HEAD");
    const reviewer: HandoffRecord = {
      ...combine,
      run_id: RUN,
      turn_index: 3,
      role: "reviewer",
      repo: { branch: "main", head_before: commit, head_after: reviewed, commits: [reviewed] },
      artifacts_read: combine.artifacts_written,
    };
    const verdict = await verifyContinuation(main.repoDir, combine, reviewer);
    assert.equal(verdict.verdict, "CONTINUED", verdict.failedCheckIds.join(", "));
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyContinuation: a reviewer built on a commit that is not the combine record's merge is not CONTINUED (stale)", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record: combine } = await writeCombined(main, commit, [a, b]);
    await git(main.repoDir, ["checkout", "--quiet", "-b", "side", main.baseSha]);
    await writeFiles(main.repoDir, { "side.txt": "side\n" });
    await git(main.repoDir, ["add", "side.txt"]);
    await git(main.repoDir, ["commit", "--quiet", "-m", "side"]);
    const side = await revParse(main.repoDir, "HEAD");
    const reviewer: HandoffRecord = {
      ...combine,
      run_id: RUN,
      turn_index: 3,
      role: "reviewer",
      repo: { branch: "side", head_before: main.baseSha, head_after: side, commits: [side] },
      artifacts_read: combine.artifacts_written,
    };
    const verdict = await verifyContinuation(main.repoDir, combine, reviewer);
    assert.notEqual(verdict.verdict, "CONTINUED");
    assert.ok(verdict.failedCheckIds.includes("C1_ANCESTRY"));
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("verifyContinuation: a combine record from another run, whose merge is not in the reviewer's history, is not CONTINUED", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record: combine } = await writeCombined(main, commit, [a, b]);
    await git(main.repoDir, ["checkout", "--quiet", "-b", "other", main.baseSha]);
    await writeFiles(main.repoDir, { "other.txt": "other run\n" });
    await git(main.repoDir, ["add", "other.txt"]);
    await git(main.repoDir, ["commit", "--quiet", "-m", "other run"]);
    const otherMerge = await revParse(main.repoDir, "HEAD");
    await git(main.repoDir, ["checkout", "--quiet", "main"]);
    await writeFiles(main.repoDir, { "review.txt": "reviewed\n" });
    await git(main.repoDir, ["add", "review.txt"]);
    await git(main.repoDir, ["commit", "--quiet", "-m", "review"]);
    const reviewed = await revParse(main.repoDir, "HEAD");
    const reviewer: HandoffRecord = {
      ...combine,
      run_id: RUN,
      turn_index: 3,
      role: "reviewer",
      repo: { branch: "main", head_before: commit, head_after: reviewed, commits: [reviewed] },
      artifacts_read: combine.artifacts_written,
    };
    const otherRun: HandoffRecord = { ...combine, run_id: OTHER_RUN, repo: { ...combine.repo, head_after: otherMerge } };
    const verdict = await verifyContinuation(main.repoDir, otherRun, reviewer);
    assert.notEqual(verdict.verdict, "CONTINUED");
    assert.ok(verdict.failedCheckIds.includes("C1_ANCESTRY"));
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

// ---- Round 3: the sidecar of a record cut off before it was written, the neutral check of a found merge, and the commit that a cancel does not kill ----

test("a record without its sidecar that verifies against git gets the sidecar from the record's bytes; the record is not rewritten", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record, path } = await writeCombined(main, commit, [a, b]);
    const sidecar = combineHashPath(main.repoDir, OSA_RUN, PHASE);
    const stored = await readFile(path);
    await rm(sidecar);

    const restored = await restoreCombineSidecar(verifyInput(main, record));
    assert.deepEqual(restored, { ok: true, restored: true });
    assert.equal((await readFile(sidecar, "utf8")).trim(), hashOf(stored), "the sidecar is the hash of the record's bytes");
    assert.deepEqual(await readFile(path), stored, "the record is untouched");
    assert.equal((await sealCombineSeed(verifyInput(main, record))).ok, true, "the restored record seals");
    assert.deepEqual(await restoreCombineSidecar(verifyInput(main, record)), { ok: true, restored: false }, "a sidecar that is there is left alone");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a record without its sidecar that does not verify against git is not given one, whatever it says", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record, path } = await writeCombined(main, commit, [a, b]);
    const sidecar = combineHashPath(main.repoDir, OSA_RUN, PHASE);
    const edited: HandoffRecord = {
      ...record,
      artifacts_written: record.artifacts_written.map((f) => (f.path === "src/slug.ts" ? { ...f, sha256: hashOf("edited") } : f)),
    };
    await writeHandoffRecord(path, edited);
    await rm(sidecar);
    const stored = await readFile(path);

    const refused = await restoreCombineSidecar(verifyInput(main, edited));
    assert.equal(refused.ok, false);
    if (refused.ok) throw new Error("expected a refusal");
    assert.match(refused.reason, /does not verify against git/);
    assert.equal(existsSync(sidecar), false, "no sidecar was written");
    assert.deepEqual(await readFile(path), stored, "the record was not overwritten");

    const wrongBase = await restoreCombineSidecar({ ...verifyInput(main, record), baseSha: "1".repeat(40) });
    assert.equal(wrongBase.ok, false);
    assert.equal(existsSync(sidecar), false);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a record that is missing, or that is not the one stored, gets no sidecar", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const { record, path } = await writeCombined(main, commit, [a, b]);
    const sidecar = combineHashPath(main.repoDir, OSA_RUN, PHASE);
    await rm(sidecar);
    const other: HandoffRecord = { ...record, work_done: "not what is stored" };
    const mismatch = await restoreCombineSidecar(verifyInput(main, other));
    assert.equal(mismatch.ok, false);
    assert.equal(existsSync(sidecar), false);
    await rm(path);
    const missing = await restoreCombineSidecar(verifyInput(main, record));
    assert.equal(missing.ok, false);
    assert.equal(existsSync(path) || existsSync(sidecar), false, "nothing was written");
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("neutralCommitProblem is null for the combine's own commit, and gives commitCombine's refusal for a commit a hook added attribution to", async () => {
  const clean = await combinedMain();
  try {
    assert.equal(await neutralCommitProblem(clean.main.repoDir, clean.commit), null);
  } finally {
    await cleanup(clean.main.repoDir, clean.main.rootDir);
  }
  const { main, mergedFiles } = await mergedMain();
  try {
    await installHook(main, "commit-msg", ["#!/bin/sh", "printf '\\nCo-Authored-By: Claude <noreply@anthropic.com>\\n' >> \"$1\"", "exit 0"]);
    const done = await afterApproval(() => commitCombine({ repoDir: main.repoDir, phase: PHASE, parts: ["A", "B"], mergedFiles }));
    assert.equal(done.ok, false);
    if (done.ok) throw new Error("expected a refusal");
    const head = await revParse(main.repoDir, "HEAD");
    assert.equal(await neutralCommitProblem(main.repoDir, head), done.reason, "the same words, whether the merge was just committed or found later");
    assert.match(done.reason, /Remove that commit yourself/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("one record per part verifies, and so does a part whose blocked first turn was finished by a second", async () => {
  for (const blockedFirst of [false, true]) {
    const main = await makeMain();
    try {
      const a = await addPart(main, "A", ["src/slug.ts", "src/slug.test.ts"], RUN_A, A_FILES);
      const b = await addPart(main, "B", ["src/clamp.ts", "src/clamp.test.ts"], RUN_B, B_FILES);
      await attest(a, 0, main.baseSha, refsOf(A_FILES), SPEC, blockedFirst ? "blocked" : "completed");
      if (blockedFirst) {
        const afterTurnZero = await tipOf(a);
        await commitInPart(a, { "src/slug.ts": "export const slug = 2;\n" });
        await attest(a, 1, afterTurnZero, []);
      }
      await attest(b, 0, main.baseSha, refsOf(B_FILES));
      const commit = await combineAndCommit(main, [a, b]);
      const { record, warnings } = await writeCombined(main, commit, [a, b]);
      assert.deepEqual(warnings, []);
      assert.equal(record.artifacts_written.length, 4);
      assert.equal((await verifyCombineRecord(verifyInput(main, record))).ok, true);
    } finally {
      await cleanup(main.repoDir, main.rootDir);
    }
  }
});

/** Rewrites a part's builder record at `turn` without its `halt` key, as an agent that ignored the schema would leave it. */
async function breakRecord(part: Part, turn: number): Promise<string> {
  const path = handoffPath(part.worktreePath, part.phaseRunId, PHASE, turn, "executor", "claude-code");
  const raw = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
  delete raw["halt"];
  await writeFile(path, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  return path;
}

test("a part's record without halt is refused with the same line as before, and names the file so it can be asked for again", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const path = await breakRecord(b, 0);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, false);
    if (out.ok) return;
    assert.match(out.reason, /Part B's record 000-executor-claude-code\.json could not be read: .*expected object, received undefined/);
    assert.deepEqual({ letter: out.unreadable?.letter, name: out.unreadable?.name, path: out.unreadable?.path }, { letter: "B", name: "000-executor-claude-code.json", path });
    assert.match(out.unreadable?.problem ?? "", /halt/);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});

test("a record left invalid by a turn that was asked again is skipped when a later turn's record of the part is valid", async () => {
  const { main, a, b, commit } = await combinedMain();
  try {
    const stale = await breakRecord(b, 0);
    // The repair of that turn is written under the next turn number, as the run loop does; the stale file stays behind.
    await attest(b, 1, main.baseSha, refsOf(B_FILES));
    assert.equal(existsSync(stale), true);
    const out = await writeCombineRecord({ repoDir: main.repoDir, osaRunId: OSA_RUN, runId: RUN, phase: PHASE, turnIndex: 2, baseSha: main.baseSha, mergeSha: commit, parts: [a, b] });
    assert.equal(out.ok, true, out.ok ? "" : out.reason);
  } finally {
    await cleanup(main.repoDir, main.rootDir);
  }
});
