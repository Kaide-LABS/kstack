// The parallel-parts gate record (SW5 step 10): its schema, reading and writing, the check that lets parallel building run only for a valid record of
// this OSA build (passed 3 of 3 runs or more, a resume checked, the build stamp's hash), and where the record lives (the user's OSA folder, never a
// project). Temporary folders only: the real home is never touched.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { BuildStamp } from "../verify/build-stamp.ts";
import { writeBuildStamp } from "../verify/build-stamp.ts";
import { checkParallelGate, GATE_NOT_PASSED, ParallelGate, parallelGateCheck, parallelGatePath, readParallelGate, runningBuildStamp, writeParallelGate } from "./parallel-gate.ts";
import type { ParallelGate as Gate, ParallelGateRead } from "./parallel-gate.ts";

const HASH = "a".repeat(64);
const EMPTY_DIGEST = createHash("sha256").digest("hex");

function gate(over: Partial<Gate> = {}): Gate {
  return { schema_version: 1, passed_at: "2026-12-01T10:00:00.000Z", osa_build_hash: HASH, runs_passed: 3, runs_total: 3, resume_checked: true, ...over };
}

function ok(over: Partial<Gate> = {}): ParallelGateRead {
  return { kind: "ok", record: gate(over) };
}

function stamp(hash: string, fileCount = 120): BuildStamp {
  return { schema_version: 1, source_hash: hash, built_at: "2026-12-01T09:00:00.000Z", file_count: fileCount };
}

async function scratch(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "osa-gate-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

test("the gate schema accepts a complete record and refuses a missing, extra or badly typed field", () => {
  assert.equal(ParallelGate.safeParse(gate()).success, true);
  const { resume_checked: _omitted, ...missing } = gate();
  assert.equal(ParallelGate.safeParse(missing).success, false);
  assert.equal(ParallelGate.safeParse({ ...gate(), extra: 1 }).success, false);
  assert.equal(ParallelGate.safeParse({ ...gate(), osa_build_hash: "not-a-hash" }).success, false);
  assert.equal(ParallelGate.safeParse({ ...gate(), runs_passed: "3" }).success, false);
  assert.equal(ParallelGate.safeParse({ ...gate(), schema_version: 2 }).success, false);
});

test("a valid record of this build, 3 of 3 runs with a resume checked, allows parallel building", () => {
  assert.deepEqual(parallelGateCheck(ok(), stamp(HASH)), { allowed: true });
  assert.deepEqual(parallelGateCheck(ok({ runs_passed: 5, runs_total: 5 }), stamp(HASH)), { allowed: true });
});

test("an absent gate record refuses parallel building and says so", () => {
  const check = parallelGateCheck({ kind: "absent" }, stamp(HASH));
  assert.equal(check.allowed, false);
  assert.equal(check.allowed ? "" : check.reason, GATE_NOT_PASSED);
});

test("an invalid gate record refuses parallel building and names why it is invalid", () => {
  const check = parallelGateCheck({ kind: "invalid", reason: "it is not valid JSON" }, stamp(HASH));
  assert.equal(check.allowed, false);
  assert.match(check.allowed ? "" : check.reason, /is not valid \(it is not valid JSON\)/);
});

test("a record made by build A is refused by build B: each build's stamp decides for itself", () => {
  const recordOfA = ok({ osa_build_hash: "b".repeat(64) });
  const check = parallelGateCheck(recordOfA, stamp("c".repeat(64)));
  assert.equal(check.allowed, false);
  assert.match(check.allowed ? "" : check.reason, /by a different KStack build/);
  assert.deepEqual(parallelGateCheck(recordOfA, stamp("b".repeat(64))), { allowed: true });
});

test("no build stamp refuses parallel building, whatever the record says", () => {
  const check = parallelGateCheck(ok(), null);
  assert.equal(check.allowed, false);
  assert.match(check.allowed ? "" : check.reason, /no usable build stamp/);
});

test("a stamp that covers no files, or whose hash is the digest of no input, refuses parallel building", () => {
  const none = parallelGateCheck(ok({ osa_build_hash: EMPTY_DIGEST }), stamp(EMPTY_DIGEST, 0));
  assert.equal(none.allowed, false);
  const emptyInput = parallelGateCheck(ok({ osa_build_hash: EMPTY_DIGEST }), stamp(EMPTY_DIGEST, 5));
  assert.equal(emptyInput.allowed, false);
  const zeroFiles = parallelGateCheck(ok({ osa_build_hash: HASH }), stamp(HASH, 0));
  assert.equal(zeroFiles.allowed, false);
});

test("fewer than three runs, or any run not passed, refuses parallel building with the count", () => {
  const short = parallelGateCheck(ok({ runs_passed: 2, runs_total: 2 }), stamp(HASH));
  assert.equal(short.allowed, false);
  assert.match(short.allowed ? "" : short.reason, /recorded 2 run\(s\); at least 3 are needed/);
  const failed = parallelGateCheck(ok({ runs_passed: 2, runs_total: 3 }), stamp(HASH));
  assert.equal(failed.allowed, false);
  assert.match(failed.allowed ? "" : failed.reason, /passed 2 of 3 runs; all must pass/);
});

test("a gate without a checked resume refuses parallel building", () => {
  const check = parallelGateCheck(ok({ resume_checked: false }), stamp(HASH));
  assert.equal(check.allowed, false);
  assert.match(check.allowed ? "" : check.reason, /did not check resuming a stopped part/);
});

test("the record lives in the user's OSA folder by default, or at OSA_PARALLEL_GATE, and never in a project", () => {
  const home = parallelGatePath(undefined, {});
  assert.match(home, /[\\/]\.osa[\\/]parallel-gate\.json$/);
  assert.equal(parallelGatePath(undefined, { OSA_PARALLEL_GATE: "C:/tmp/gate.json" }), "C:/tmp/gate.json");
  assert.equal(parallelGatePath("C:/tmp/explicit.json", { OSA_PARALLEL_GATE: "C:/tmp/gate.json" }), "C:/tmp/explicit.json");
});

test("under the test runner with neither an explicit path nor the override, the record is not located: nothing is read, and parallel building is refused", async () => {
  assert.throws(() => parallelGatePath(undefined, { NODE_TEST_CONTEXT: "child-v8" }), /test runner/);
  const saved = process.env["OSA_PARALLEL_GATE"];
  delete process.env["OSA_PARALLEL_GATE"];
  try {
    assert.deepEqual(await readParallelGate(), { kind: "unlocated", reason: "no gate path is set under the test runner" });
    const check = await checkParallelGate(undefined, stamp(HASH));
    assert.deepEqual(check, { allowed: false, reason: GATE_NOT_PASSED });
  } finally {
    if (saved !== undefined) process.env["OSA_PARALLEL_GATE"] = saved;
  }
});

test("an agent-style write of <project>/.osa/parallel-gate.json has no effect: the gate is read from its own path only", async (t) => {
  const project = await scratch(t);
  const outside = await scratch(t);
  await mkdir(join(project, ".osa"), { recursive: true });
  await writeFile(join(project, ".osa", "parallel-gate.json"), JSON.stringify(gate({ osa_build_hash: HASH })), "utf8");
  const path = join(outside, "parallel-gate.json");
  assert.deepEqual(await readParallelGate(path), { kind: "absent" });
  assert.deepEqual(await checkParallelGate(path, stamp(HASH)), { allowed: false, reason: GATE_NOT_PASSED });
});

test("writeParallelGate writes a record to the explicit path that reads back, and refuses an invalid one without writing", async (t) => {
  const dir = await scratch(t);
  const path = join(dir, "nested", "parallel-gate.json");
  await writeParallelGate(path, gate());
  const read = await readParallelGate(path);
  assert.equal(read.kind, "ok");
  assert.deepEqual(read.kind === "ok" ? read.record : null, gate());
  await assert.rejects(writeParallelGate(path, { ...gate(), runs_passed: -1 }));
  assert.deepEqual(await readParallelGate(path), read);
});

test("the record is read from its path: absent, unreadable JSON and a wrong schema are told apart", async (t) => {
  const dir = await scratch(t);
  const path = join(dir, "parallel-gate.json");
  assert.deepEqual(await readParallelGate(path), { kind: "absent" });
  await writeFile(path, "{ not json", "utf8");
  assert.equal((await readParallelGate(path)).kind, "invalid");
  await writeFile(path, JSON.stringify({ ...gate(), extra: true }), "utf8");
  assert.equal((await readParallelGate(path)).kind, "invalid");
});

test("the gate is checked against the stamp of the running build, and a record for another build is refused", async (t) => {
  const dir = await scratch(t);
  const path = join(dir, "parallel-gate.json");
  await writeParallelGate(path, gate({ osa_build_hash: HASH }));
  assert.deepEqual(await checkParallelGate(path, stamp(HASH)), { allowed: true });
  assert.equal((await checkParallelGate(path, stamp("c".repeat(64)))).allowed, false);
  assert.equal(JSON.parse(await readFile(path, "utf8")).osa_build_hash, HASH);
});

test("from dist/, the gate compares with the stamp the process started with: a stamp written to disk after start is ignored", async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, "dist"), { recursive: true });
  const built = "b".repeat(64);
  await writeFile(join(root, "dist", "build-stamp.json"), JSON.stringify(stamp(built)), "utf8");
  const startup = stamp(HASH);
  assert.deepEqual(runningBuildStamp({ root, runningFromDist: true, startupStamp: startup }), startup, "the process's own stamp is used");
  const onDisk = runningBuildStamp({ root, runningFromDist: true, startupStamp: startup });
  assert.equal(parallelGateCheck(ok({ osa_build_hash: built }), onDisk).allowed, false, "a record for the build written after start is refused");
  assert.deepEqual(parallelGateCheck(ok({ osa_build_hash: HASH }), onDisk), { allowed: true });
  assert.equal(runningBuildStamp({ root, runningFromDist: true, startupStamp: null }), null, "a process that started with no stamp has none");
});

test("from src/, the gate uses dist's stamp only while dist/ matches src/: a stale dist stamp is refused", async (t) => {
  const root = await scratch(t);
  await mkdir(join(root, "src"), { recursive: true });
  await writeFile(join(root, "src", "a.ts"), "export const a = 1;\n", "utf8");
  await mkdir(join(root, "dist"), { recursive: true });
  await writeFile(join(root, "dist", "build-stamp.json"), JSON.stringify(stamp("b".repeat(64), 1)), "utf8");
  assert.equal(runningBuildStamp({ root, runningFromDist: false, startupStamp: null }), null, "dist/ does not match src/");
  const fresh = writeBuildStamp(root);
  assert.deepEqual(runningBuildStamp({ root, runningFromDist: false, startupStamp: null }), fresh, "dist/ matches src/");
});
