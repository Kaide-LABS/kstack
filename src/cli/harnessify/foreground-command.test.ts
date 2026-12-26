import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runForegroundCommand } from "./control.ts";
import type { NotifyMessage } from "./notify.ts";
import { resolveRunLocation } from "./run-index.ts";

const RUN = "fg-cmd-1";

function sink(): { write(c: string): void; text(): string } {
  let s = "";
  return { write: (c) => void (s += c), text: () => s };
}

async function setup(t: { after(fn: () => Promise<void>): void }) {
  const repo = await mkdtemp(join(tmpdir(), "harnessify-fgc-repo-"));
  const home = await mkdtemp(join(tmpdir(), "harnessify-fgc-home-"));
  t.after(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  const calls: NotifyMessage[] = [];
  const printed: unknown[] = [];
  const base = {
    repoDir: repo,
    runId: RUN,
    indexDir: join(home, "index"),
    pid: 1,
    host: "h",
    pollIntervalMs: 10,
    err: sink(),
    now: () => new Date("2026-01-01T00:00:00Z"),
    notifier: (m: NotifyMessage) => (calls.push(m), Promise.resolve()),
    print: async (r: unknown) => void printed.push(r),
  };
  return { repo, home, calls, printed, base };
}

test("a foreground run that throws still sends one FAILED notification when notify is on, then rethrows", async (t) => {
  const { calls, printed, base } = await setup(t);
  await assert.rejects(
    runForegroundCommand({ ...base, notifyEnabled: async () => true, run: () => Promise.reject(new Error("boom")) }),
    /boom/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.title, "KStack run failed");
  assert.ok(calls[0]?.body.startsWith(`${RUN} | tests:`));
  assert.deepEqual(printed, [], "no report is printed for a thrown run");
});

test("a foreground run that throws sends nothing when notify is off", async (t) => {
  const { calls, base } = await setup(t);
  await assert.rejects(runForegroundCommand({ ...base, notifyEnabled: async () => false, run: () => Promise.reject(new Error("boom")) }), /boom/);
  assert.deepEqual(calls, []);
});

test("a normal return prints the report, then notifies once with the run's status", async (t) => {
  const { calls, printed, base } = await setup(t);
  const report = { ok: true, stage: "summary" };
  const r = await runForegroundCommand({ ...base, notifyEnabled: async () => true, run: async () => report });
  assert.deepEqual(r, report);
  assert.deepEqual(printed, [report]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.title, "KStack run completed");
});

test("the foreground run records its repo dir so the verbs can find it from another cwd", async (t) => {
  const { repo, base } = await setup(t);
  const elsewhere = await mkdtemp(join(tmpdir(), "harnessify-fgc-cwd-"));
  t.after(() => rm(elsewhere, { recursive: true, force: true }));
  await runForegroundCommand({ ...base, notifyEnabled: async () => false, run: async () => ({ ok: true }) });
  assert.deepEqual(await resolveRunLocation(elsewhere, base.indexDir, RUN), { repoDir: resolve(repo), runsDir: resolve(repo, ".osa", "runs") });
});
