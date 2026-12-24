import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRunSnapshot } from "./run-store.ts";
import { makeFakeRun } from "./fixtures.test-helper.ts";

test("an unknown id returns null", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "harnessify-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.equal(await readRunSnapshot(dir, "nope"), null);
});

test("a folder with no events is running with eventCount 0", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const s = await readRunSnapshot(run.runsDir, run.runId);
  assert.ok(s);
  assert.equal(s.status, "running");
  assert.equal(s.eventCount, 0);
  assert.equal(s.lastEventType, null);
  assert.equal(s.folder, run.folder);
});

test("events plus a completed final state give completed", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await run.appendEvent("seats_resolved");
  await run.suite("passed");
  await run.finish({ ok: true, review: "different model family", stage: "summary" });
  const s = await readRunSnapshot(run.runsDir, run.runId);
  assert.ok(s);
  assert.equal(s.status, "completed");
  assert.equal(s.eventCount, 2);
  assert.equal(s.lastEventType, "seats_resolved");
  assert.equal(s.stage, "summary");
  assert.deepEqual(s.verification, { tests: "passed", typecheck: "not recorded", reviewVerdict: "different model family" });
});

test("a failed final state gives failed, and an error or cancel is recognised", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ ok: false });
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "failed");
  await run.finish({ error: "boom" });
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "failed");
  await run.finish({ cancelled: true });
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "cancelled");
});

test("missing verification gives not recorded", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ ok: true });
  const s = await readRunSnapshot(run.runsDir, run.runId);
  assert.deepEqual(s?.verification, { tests: "not recorded", typecheck: "not recorded", reviewVerdict: "not recorded" });
});

async function writeFinal(folder: string, file: string, finishedAt: string, kind: "ok" | "failed" | "cancelled"): Promise<void> {
  const body =
    kind === "cancelled"
      ? { finished_at: finishedAt, report: null, error: null, cancelled: true }
      : kind === "failed"
        ? { finished_at: finishedAt, report: null, error: "boom", cancelled: false }
        : { finished_at: finishedAt, report: { ok: true, stage: "summary" }, error: null, cancelled: false };
  await writeFile(join(folder, file), JSON.stringify(body), "utf8");
}

async function writeRequest(folder: string, runId: string): Promise<void> {
  await writeFile(join(folder, "cancel-request.json"), JSON.stringify({ runId, requestedAt: "2026-01-01T00:00:00.000Z" }), "utf8");
}

test("precedence: cli-result.json alone is the final state", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "failed");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "failed");
});

test("precedence: with both final files, the later finished_at wins (either way)", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFinal(run.folder, "mcp-result.json", "2026-01-01T00:00:00.000Z", "failed");
  await writeFinal(run.folder, "cli-result.json", "2026-01-02T00:00:00.000Z", "ok");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "completed");
  await writeFinal(run.folder, "mcp-result.json", "2026-01-03T00:00:00.000Z", "cancelled");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "cancelled");
});

test("precedence: an unparsable mcp-result.json falls back to cli-result.json", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFile(join(run.folder, "mcp-result.json"), "{not json", "utf8");
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "ok");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "completed");
});

test("precedence row 1: a completed final state wins over a cancel request", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "ok");
  await writeRequest(run.folder, run.runId);
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "completed");
});

test("precedence row 2: a cancel request with no final state, or a failed one, gives cancelled", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeRequest(run.folder, run.runId);
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "cancelled");
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "failed");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "cancelled");
});

test("precedence row 3: no request gives the final state's status, or running", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "running");
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "cancelled");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "cancelled");
});

test("a malformed or foreign cancel request is ignored", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFile(join(run.folder, "cancel-request.json"), "{oops", "utf8");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "running");
  await writeRequest(run.folder, "other-run");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "running");
  await writeFinal(run.folder, "cli-result.json", "2026-01-01T00:00:00.000Z", "failed");
  assert.equal((await readRunSnapshot(run.runsDir, run.runId))?.status, "failed");
});