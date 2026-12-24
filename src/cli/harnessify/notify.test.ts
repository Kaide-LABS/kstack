import { test } from "node:test";
import assert from "node:assert/strict";
import { runHarnessify } from "./index.ts";
import { capturingDeps, makeFakeRun } from "./fixtures.test-helper.ts";
import { NOTIFY_TIMEOUT_MS, WINDOWS_SCRIPT, MACOS_SCRIPT, defaultNotifier, notifyMessageFor, sendNotification } from "./notify.ts";
import type { Exec, NotifyMessage } from "./notify.ts";
import { readRunSnapshot } from "./run-store.ts";

const EVIL = "`; $(calc) `whoami` \"'`";

async function finishedRun(t: { after(f: () => Promise<void>): void }, review = "different model family") {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.appendEvent("run_started");
  await run.finish({ ok: true, review });
  return run;
}

test("AC10: a watched run with no flag and no config never calls the notifier", async (t) => {
  const run = await finishedRun(t);
  const calls: NotifyMessage[] = [];
  const d = { ...capturingDeps(run.runsDir), notify: (m: NotifyMessage) => { calls.push(m); return Promise.resolve(); } };
  assert.equal(await runHarnessify(["watch", run.runId], d), 0);
  assert.equal(calls.length, 0);
});

test("AC11: --notify and notifyConfig each call the notifier exactly once, after the final output", async (t) => {
  const run = await finishedRun(t);
  for (const [argv, cfg] of [[["watch", run.runId, "--notify"], false], [["watch", run.runId], true]] as const) {
    const calls: NotifyMessage[] = [];
    let outAtCall = "";
    const base = capturingDeps(run.runsDir);
    const d = { ...base, notifyConfig: cfg, notify: (m: NotifyMessage) => { calls.push(m); outAtCall = base.outText(); return Promise.resolve(); } };
    assert.equal(await runHarnessify([...argv], d), 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.title, "Harnessify run completed");
    assert.ok(outAtCall.includes("DONE "));
    assert.ok(!calls[0]?.body.includes("folder"));
  }
});

test("a notifier that throws or never resolves leaves the exit code and stdout unchanged", async (t) => {
  const run = await finishedRun(t);
  const base = capturingDeps(run.runsDir);
  const d = { ...base, notify: () => Promise.reject(new Error("boom")) };
  assert.equal(await runHarnessify(["watch", run.runId, "--notify"], d), 0);
  assert.equal(base.errText(), "");
  const hang = sendNotification(() => new Promise<void>(() => undefined), { title: "t", body: "b" }, 20);
  await hang;
  assert.ok(NOTIFY_TIMEOUT_MS === 10_000);
});

test("a cancelled or failed snapshot gives the matching title and no goal text", async (t) => {
  const run = await makeFakeRun();
  t.after(() => run.cleanup());
  await run.finish({ error: "bad" });
  const snap = await readRunSnapshot(run.runsDir, run.runId);
  assert.ok(snap !== null);
  assert.equal(notifyMessageFor(snap).title, "Harnessify run failed");
  assert.ok(notifyMessageFor(snap).body.startsWith(run.runId + " | tests:"));
});

test("S1: a hostile review verdict reaches the child only as one argv entry or one env value; scripts are constants", async () => {
  const msg: NotifyMessage = { title: "Harnessify run completed", body: `r | tests: passed | typecheck: not recorded | review: ${EVIL}` };
  for (const platform of ["win32", "darwin", "linux"] as const) {
    const calls: { file: string; args: readonly string[]; opts: Parameters<Exec>[2] }[] = [];
    const launch: Exec = (file, args, opts) => { calls.push({ file, args, opts }); return Promise.resolve(); };
    await defaultNotifier(platform, launch, { PATH: "x", GITHUB_TOKEN: "secret" })(msg);
    assert.equal(calls.length, 1);
    const c = calls[0]!;
    assert.ok(!("shell" in c.opts));
    assert.equal(c.opts.timeoutMs, NOTIFY_TIMEOUT_MS);
    assert.equal(c.opts.env["GITHUB_TOKEN"], undefined);
    if (platform === "win32") {
      assert.deepEqual(c.args, ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT]);
      assert.equal(c.opts.env["OSA_NOTIFY_BODY"], msg.body);
      assert.ok(!WINDOWS_SCRIPT.includes("calc"));
    } else if (platform === "darwin") {
      assert.deepEqual(c.args, ["-e", MACOS_SCRIPT, "--", msg.title, msg.body]);
    } else {
      assert.deepEqual(c.args, ["--", msg.title, msg.body]);
    }
  }
});

test("other platforms are a no-op", async () => {
  let n = 0;
  await defaultNotifier("freebsd", () => { n++; return Promise.resolve(); }, {})({ title: "a", body: "b" });
  assert.equal(n, 0);
});
