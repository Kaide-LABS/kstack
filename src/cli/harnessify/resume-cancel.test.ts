import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { runHarnessify } from "./index.ts";
import { capturingDeps, makeFakeRun } from "./fixtures.test-helper.ts";
import type { FakeRun } from "./fixtures.test-helper.ts";

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

function withFakes(run: FakeRun, cancelCode = 0) {
  const resumes: { runId: string; acceptRisky: boolean }[] = [];
  const cancels: string[] = [];
  const d = capturingDeps(run.runsDir);
  d.resume = (runId, opts) => (resumes.push({ runId, ...opts }), Promise.resolve(0));
  d.cancel = (runId) => (cancels.push(runId), Promise.resolve(cancelCode));
  return { d, resumes, cancels };
}

async function foreground(run: FakeRun, host = "test-host"): Promise<void> {
  await writeFile(join(run.folder, "cli-run.json"), JSON.stringify({ runId: run.runId, pid: 12345, host, startedAt: "2026-01-01T00:00:00Z" }), "utf8");
}

test("AC13: resume on a failed run with build_started calls the fake resume once; --accept-risky reaches it", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("build_started");
  await run.finish({ error: "turn failed" });
  const a = withFakes(run);
  assert.equal(await runHarnessify(["resume", run.runId], a.d), 0);
  assert.deepEqual(a.resumes, [{ runId: run.runId, acceptRisky: false }]);
  const b = withFakes(run);
  assert.equal(await runHarnessify(["resume", run.runId, "--accept-risky"], b.d), 0);
  assert.deepEqual(b.resumes, [{ runId: run.runId, acceptRisky: true }]);
});

test("resume returns 1 when the fake resume fails", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("build_started");
  await run.finish({ cancelled: true });
  const a = withFakes(run);
  a.d.resume = () => Promise.resolve(3);
  assert.equal(await runHarnessify(["resume", run.runId], a.d), 1);
});

test("resume refuses a running run, an unknown id, and a failed run without build_started", async (t) => {
  const running = await makeFakeRun();
  const noBuild = await makeFakeRun("run-2");
  t.after(async () => {
    await running.cleanup();
    await noBuild.cleanup();
  });
  await running.appendEvent("build_started");
  const a = withFakes(running);
  assert.equal(await runHarnessify(["resume", running.runId], a.d), 1);
  assert.equal(await runHarnessify(["resume", "no-such-run"], a.d), 1);
  assert.match(a.d.errText(), /unknown run no-such-run/);
  await noBuild.finish({ error: "x" });
  const b = withFakes(noBuild);
  assert.equal(await runHarnessify(["resume", noBuild.runId], b.d), 1);
  assert.match(b.d.errText(), /osa_build/);
  assert.deepEqual([...a.resumes, ...b.resumes], []);
});

test("AC14: cancel on a running foreground run writes the request, calls the fake cancel once, and status reports cancelled", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await foreground(run);
  const a = withFakes(run);
  assert.equal(await runHarnessify(["cancel", run.runId], a.d), 0);
  assert.deepEqual(a.cancels, [run.runId]);
  const req = JSON.parse(await readFile(join(run.folder, "cancel-request.json"), "utf8")) as { runId: string; requestedAt: string };
  assert.equal(req.runId, run.runId);
  assert.equal(typeof req.requestedAt, "string");
  const s = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["status", run.runId, "--json"], s), 0);
  assert.equal((JSON.parse(s.outText()) as { status: string }).status, "cancelled");
});

test("cancel refuses a completed run, a run without cli-run.json, another host, and a second cancel", async (t) => {
  const done = await makeFakeRun();
  const mcp = await makeFakeRun("run-mcp");
  const remote = await makeFakeRun("run-remote");
  const twice = await makeFakeRun("run-twice");
  t.after(async () => {
    for (const r of [done, mcp, remote, twice]) await r.cleanup();
  });
  await foreground(done);
  await done.finish({ ok: true });
  await foreground(remote, "other-host");
  await foreground(twice);
  for (const r of [done, mcp, remote]) {
    const a = withFakes(r);
    assert.equal(await runHarnessify(["cancel", r.runId], a.d), 1, r.runId);
    assert.deepEqual(a.cancels, []);
    assert.equal(await exists(join(r.folder, "cancel-request.json")), false, r.runId);
  }
  const first = withFakes(twice);
  assert.equal(await runHarnessify(["cancel", twice.runId], first.d), 0);
  const before = await readFile(join(twice.folder, "cancel-request.json"), "utf8");
  const second = withFakes(twice);
  assert.equal(await runHarnessify(["cancel", twice.runId], second.d), 1);
  assert.deepEqual(second.cancels, []);
  assert.equal(await readFile(join(twice.folder, "cancel-request.json"), "utf8"), before);
});

test("cancel on an MCP run says to use osa_cancel; an unknown id returns 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  const a = withFakes(run);
  assert.equal(await runHarnessify(["cancel", run.runId], a.d), 1);
  assert.match(a.d.errText(), /osa_cancel/);
  assert.equal(await runHarnessify(["cancel", "nope"], a.d), 1);
  assert.match(a.d.errText(), /unknown run nope/);
});

test("a fake cancel that fails removes the request this command created; exit 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await foreground(run);
  const a = withFakes(run, 1);
  assert.equal(await runHarnessify(["cancel", run.runId], a.d), 1);
  assert.deepEqual(a.cancels, [run.runId]);
  assert.equal(await exists(join(run.folder, "cancel-request.json")), false);
});

test("watch with --json --notify is routed and accepted (not a usage error)", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ ok: true });
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId, "--json", "--notify"], d), 0);
  assert.equal((JSON.parse(d.outText()) as { status: string }).status, "completed");
});

test("a cancelled run makes watch print FAILED and exit 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await foreground(run);
  const a = withFakes(run);
  assert.equal(await runHarnessify(["cancel", run.runId], a.d), 0);
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId], d), 1);
  assert.match(d.outText(), /^FAILED /m);
});
