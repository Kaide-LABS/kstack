import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { utimes, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { lookAtRun, takeRun } from "../../osa/run-owner.ts";
import { runHarnessify } from "./index.ts";
import { capturingDeps, makeFakeRun } from "./fixtures.ts";

function lastLine(text: string): string {
  const lines = text.split("\n").filter((l) => l !== "");
  return lines[lines.length - 1] ?? "";
}

test("AC4: watch on a completed run exits 0 with a DONE line carrying verification and folder", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started", { files: 0 });
  await run.suite("passed");
  await run.finish({ ok: true, review: "different model family" });
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId], d), 0);
  const last = lastLine(d.outText());
  assert.ok(last.startsWith("DONE "), last);
  assert.equal(last, `DONE ${run.runId} | tests: passed | typecheck: not recorded | review: different model family | folder: ${run.folder}`);
  assert.match(d.outText(), / run_started \{"files":0\}\n/);
});

test("AC5: watch on a failed run exits non-zero with a FAILED line", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await run.finish({ ok: false });
  const d = capturingDeps(run.runsDir);
  assert.notEqual(await runHarnessify(["watch", run.runId], d), 0);
  assert.ok(lastLine(d.outText()).startsWith("FAILED "));
});

test("a cancelled run gives FAILED and exit 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ cancelled: true });
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId], d), 1);
  assert.ok(lastLine(d.outText()).startsWith("FAILED "));
});

test("AC6: an event appended while the run is in progress is printed within 3 seconds", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  const d = capturingDeps(run.runsDir, 100);
  const watching = runHarnessify(["watch", run.runId], d);
  await new Promise((r) => setTimeout(r, 250));
  assert.doesNotMatch(d.outText(), /live_event/);
  const appendedAt = Date.now();
  await run.appendEvent("live_event", { n: 1 });
  while (!/live_event/.test(d.outText())) {
    assert.ok(Date.now() - appendedAt < 3000, "event not printed within 3 seconds");
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.doesNotMatch(d.outText(), /^(DONE|FAILED) /m);
  await run.finish({ ok: true });
  assert.equal(await watching, 0);
  assert.ok(lastLine(d.outText()).startsWith("DONE "));
});

test("AC7: status on a known run exits 0 and prints a summary", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["status", run.runId], d), 0);
  const out = d.outText();
  assert.match(out, new RegExp(`run: ${run.runId}`));
  assert.match(out, /status: running/);
  assert.match(out, /events: 1/);
  assert.match(out, /tests: not recorded/);
  assert.ok(out.includes(`folder: ${run.folder}`));
});

test("AC8: status --json and watch --json print exactly one JSON object", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await run.finish({ ok: true });
  const s = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["status", run.runId, "--json"], s), 0);
  const status = JSON.parse(s.outText()) as Record<string, unknown>;
  assert.equal(status["runId"], run.runId);
  assert.equal(status["status"], "completed");
  const w = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId, "--json"], w), 0);
  const watched = JSON.parse(w.outText()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(watched).sort(), ["eventCount", "folder", "runId", "status", "verification"]);
  assert.equal(watched["eventCount"], 1);
});

test("AC9: watch and status on an unknown id print an error and exit 1", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  for (const verb of ["watch", "status"]) {
    const d = capturingDeps(run.runsDir);
    assert.equal(await runHarnessify([verb, "missing-run"], d), 1);
    assert.equal(d.errText(), "error: unknown run missing-run\n");
    const j = capturingDeps(run.runsDir);
    assert.equal(await runHarnessify([verb, "missing-run", "--json"], j), 1);
    assert.deepEqual(JSON.parse(j.outText()), { error: "unknown run missing-run" });
  }
});

test("a FINAL_STATE that is not valid JSON is treated as not yet final, and watch keeps waiting", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await writeFile(join(run.folder, "mcp-result.json"), '{"finished_at": "2026', "utf8");
  const d = capturingDeps(run.runsDir, 50);
  let done = false;
  const watching = runHarnessify(["watch", run.runId], d).then((c) => ((done = true), c));
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(done, false);
  await run.finish({ ok: true });
  assert.equal(await watching, 0);
});

test("a missing verification record shows not recorded in the final line", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ ok: true });
  const d = capturingDeps(run.runsDir);
  await runHarnessify(["watch", run.runId], d);
  assert.match(lastLine(d.outText()), /\| tests: not recorded \| typecheck: not recorded \| review: not recorded \|/);
});

test("watch --json on a failed run exits 1 and prints one JSON object", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await run.finish({ ok: false });
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["watch", run.runId, "--json"], d), 1);
  const obj = JSON.parse(d.outText()) as Record<string, unknown>;
  assert.equal(obj["status"], "failed");
});


test("status never says 'tests: passed' for an unverified, flaky or failed suite, or for a baseline-only record", async (t) => {
  const { testsState } = await import("./run-store.ts");
  const e = (kind: string, phase: number, result: string) => ({ kind, phase, result });
  assert.equal(testsState(null, { runs: [e("baseline", 0, "passed")] }), "unverified", "a baseline says nothing about the built code");
  assert.equal(testsState(null, { runs: [e("baseline", 0, "passed"), e("phase", 1, "passed"), e("phase", 2, "passed")] }), "unverified", "a pass during the build is not one of the final files");
  assert.equal(testsState({ tests: { state: "passed", reason: null } }, { runs: [e("phase", 1, "failed")] }), "passed", "the finished run's report holds the answer");
  assert.equal(testsState(null, { runs: [e("baseline", 0, "passed"), e("phase", 1, "passed"), e("phase", 2, "no_command")] }), "unverified");
  assert.equal(testsState(null, { runs: [e("phase", 1, "passed"), e("phase", 2, "could_not_start")] }), "unverified");
  assert.equal(testsState(null, { runs: [e("phase", 1, "passed"), e("phase", 2, "flaky")] }), "flaky");
  assert.equal(testsState(null, { runs: [e("phase", 1, "passed"), e("phase", 2, "failed")] }), "failed");
  assert.equal(testsState(null, { runs: [e("phase", 1, "passed"), e("phase", 2, "timed_out")] }), "failed");
  assert.equal(testsState(null, { runs: [e("phase", 2, "failed"), e("phase", 2, "passed")] }), "unverified", "a later passing run replaces the failure");
  assert.equal(testsState(null, { runs: [] }), "not recorded");
  assert.equal(testsState(null, null), "not recorded");
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.suite("flaky");
  await run.finish({ ok: true });
  const d = capturingDeps(run.runsDir);
  assert.equal(await runHarnessify(["status", run.runId], d), 0);
  assert.match(d.outText(), /^tests: flaky$/m);
});

/** Another process that owned the run and was killed. */
async function ownedByTheDead(folder: string, n = 1): Promise<void> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  await writeFile(join(folder, `owner.${String(n)}.json`), JSON.stringify({ pid: child.pid, host: hostname(), process: `gone-${String(n)}`, since: new Date().toISOString(), place: "terminal" }), "utf8");
}

test("watch ends with exit 1 and says how to carry on when nobody works on the run, in text and in --json", { timeout: 60_000 }, async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("build_started");
  await ownedByTheDead(run.folder);
  const d = capturingDeps(run.runsDir, 20);
  assert.equal(await runHarnessify(["watch", run.runId], d), 1);
  assert.match(d.outText(), / build_started /);
  assert.match(lastLine(d.outText()), new RegExp(`^Nobody works on this run now.*harnessify resume ${run.runId}`));
  const j = capturingDeps(run.runsDir, 20);
  assert.equal(await runHarnessify(["watch", run.runId, "--json"], j), 1);
  const said = JSON.parse(j.outText()) as Record<string, unknown>;
  assert.equal(said["status"], "running");
  assert.match(String(said["note"]), /Nobody works on this run now/);
});

test("watch stays while a run changes hands, and gives up a run without an owner only after hours of silence", { timeout: 60_000 }, async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await ownedByTheDead(run.folder);
  let done = false;
  const d = capturingDeps(run.runsDir, 60);
  const watching = runHarnessify(["watch", run.runId], d).then((c) => ((done = true), c));
  await new Promise((r) => setTimeout(r, 400));
  const owner = await takeRun(run.folder, await lookAtRun(run.folder));
  assert.ok(owner !== null);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(done, false, "somebody took it over in time");
  await run.finish({ ok: true });
  await owner.release();
  assert.equal(await watching, 0);

  const old = await makeFakeRun("run-old");
  t.after(() => old.cleanup());
  await old.appendEvent("run_started");
  const longAgo = new Date(Date.now() - 4 * 3_600_000);
  await utimes(join(old.folder, "events.jsonl"), longAgo, longAgo);
  const o = capturingDeps(old.runsDir, 20);
  assert.equal(await runHarnessify(["watch", old.runId], o), 1);
  assert.match(lastLine(o.outText()), /^Nothing has happened in this run for more than three hours/);
});
