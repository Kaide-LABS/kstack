// What `status`, `watch` and `cancel` say about a run that had stopped and is carried on: the last word on disk is then that of the stopped attempt. The
// process that carries it on is a real one, killed where the test says so.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runHarnessify } from "./index.ts";
import { capturingDeps, makeFakeRun } from "./fixtures.ts";
import type { FakeRun } from "./fixtures.ts";
import { LiveWatchPrinter, renderLiveLine } from "./live-view.ts";
import type { LiveTurnView } from "./live-view.ts";
import { purposeWords } from "./turn-words.ts";
import { readRunSnapshot } from "./run-store.ts";

const OWNER = new URL("../../osa/run-owner.ts", import.meta.url).href;
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();

/** A run in a folder like a real one (`<repo>/.osa/runs/<id>`), so that its other records are found. */
async function run(t: TestContext): Promise<FakeRun & { readonly repo: string }> {
  const fake = await makeFakeRun();
  t.after(() => fake.cleanup());
  const runsDir = join(fake.runsDir, ".osa", "runs");
  const folder = join(runsDir, fake.runId);
  await mkdir(folder, { recursive: true });
  const event = async (name: string, data: unknown = {}): Promise<void> => writeFile(join(folder, "events.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), event: name, data })}\n`, { flag: "a" });
  return { ...fake, repo: fake.runsDir, runsDir, folder, appendEvent: event };
}

const put = (r: FakeRun, file: string, body: unknown): Promise<void> => writeFile(join(r.folder, file), JSON.stringify(body), "utf8");
const failed = { report: { ok: false, stage: "verify", tests: { state: "failed", reason: null } }, error: null, cancelled: false };

/** Another process takes the run, as `resume` does. */
async function takenByAnother(t: TestContext, folder: string): Promise<{ readonly pid: number; kill(): Promise<void> }> {
  const code = `const o = await import(${JSON.stringify(OWNER)}); const f = ${JSON.stringify(folder)}; await o.takeRun(f, await o.lookAtRun(f)); console.log("ready"); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  return {
    pid: child.pid as number,
    kill: async () => {
      child.kill("SIGKILL");
      await once(child, "exit");
    },
  };
}

const premortem = (startedAt: string): Record<string, unknown> => ({ turn_id: "call/1", role: "call", part: null, provider: "codex-cli", started_at: startedAt, last_activity_at: startedAt, tool_calls: 0, last_action: null, files_touched: [], bytes_received: 0, quiet: true, last_event: null, purpose: "premortem", about: "after phase 2" });
const say = async (r: FakeRun, ...argv: string[]): Promise<string> => {
  const d = capturingDeps(r.runsDir, 20);
  d.now = () => Date.now();
  d.hostName = hostname;
  await runHarnessify([argv[0] as string, r.runId, ...argv.slice(1)], d);
  return d.outText() + d.errText();
};

test("a failed run that a living process carries on is running, in its phase, with what it does now; once that process is killed it is stopped", { timeout: 120_000 }, async (t) => {
  const r = await run(t);
  await r.appendEvent("build_started");
  await put(r, "cli-run.json", { runId: r.runId, pid: 999_999, host: hostname(), startedAt: ago(60 * MIN) });
  await put(r, "cli-result.json", { finished_at: ago(30 * MIN), ...failed });
  assert.match(await say(r, "status"), /^status: failed$/m, "before it is carried on");

  const other = await takenByAnother(t, r.folder);
  // What the killed first attempt left in the live file is nobody's.
  await put(r, "live-turns.json", { pid: 999_999, turns: [premortem(ago(50 * MIN))], ended: [] });
  const between = await say(r, "status");
  assert.match(between, /^status: running$/m);
  assert.match(between, /^stage: build$/m);
  assert.doesNotMatch(between, /tests: failed|running turns/, "nothing of the stopped attempt");
  assert.match(between, /^now: no AI turn is running; the last event was written .* ago$/m);

  await put(r, "live-turns.json", { pid: other.pid, turns: [premortem(ago(15 * MIN))], ended: [] });
  const working = await say(r, "status");
  assert.match(working, /^status: running$/m);
  assert.match(working, /codex-cli \| Looking for hidden faults after phase 2 \| 15m \d\ds \| working for 15 min, no news from the AI tool/);
  assert.match(working, /is being worked on there/);
  const json = JSON.parse(await say(r, "status", "--json")) as { status: string; liveTurns: unknown[] };
  assert.equal(json.status, "running");
  assert.equal(json.liveTurns.length, 1);

  // The record of the terminal names a process that is gone: a cancel must not claim that it stopped this one.
  assert.match(await say(r, "cancel"), /was carried on after it had stopped, so it cannot be cancelled from here/);
  assert.match(await say(r, "resume"), /is being worked on there/);

  await other.kill();
  const crashed = await say(r, "status");
  assert.match(crashed, /^status: stopped$/m);
  assert.match(crashed, new RegExp(`Nobody works on this run now.*harnessify resume ${r.runId}`));
  assert.doesNotMatch(crashed, /running turns/);
  assert.match(await say(r, "watch"), /Nobody works on this run now/);
  assert.match(await say(r, "cancel"), /There is nothing to cancel/);
});

test("watch follows a carried-on run to its end instead of ending with the old FAILED", { timeout: 60_000 }, async (t) => {
  const r = await run(t);
  await r.appendEvent("build_started");
  await put(r, "cli-result.json", { finished_at: ago(MIN), ...failed });
  await takenByAnother(t, r.folder);
  let over = false;
  const watching = say(r, "watch").then((said) => ((over = true), said));
  await new Promise((done) => setTimeout(done, 500));
  assert.equal(over, false);
  await put(r, "mcp-result.json", { finished_at: new Date(Date.now() + 1000).toISOString(), report: { ok: true, stage: "done" }, error: null, cancelled: false });
  assert.match(await watching, /^DONE /m);
});

test("which last words an attempt that began later sets aside", async (t) => {
  const r = await run(t);
  const status = async (): Promise<string | undefined> => (await readRunSnapshot(r.runsDir, r.runId))?.status;
  const taken = (since: string): Promise<void> => put(r, "owner.2.json", { pid: process.pid, host: hostname(), process: "x", since });
  await put(r, "owner.1.json", { released: true });

  await put(r, "cli-result.json", { finished_at: ago(MIN), report: null, error: null, cancelled: true });
  await put(r, "cancel-request.json", { runId: r.runId, requestedAt: ago(2 * MIN) });
  assert.equal(await status(), "cancelled");
  await taken(ago(0));
  assert.equal(await status(), "running", "cancelled, then carried on");
  await put(r, "cancel-request.json", { runId: r.runId, requestedAt: new Date(Date.now() + 1000).toISOString() });
  assert.equal(await status(), "cancelled", "a request to this attempt counts");
  await put(r, "cancel-request.json", {});

  await put(r, "cli-result.json", { finished_at: ago(MIN), ...failed });
  await taken(ago(2 * MIN));
  assert.equal(await status(), "failed", "its own last word, when it was killed before it gave the run free");
  await taken(ago(0));
  await put(r, "cli-result.json", { finished_at: ago(MIN), report: { ok: true, stage: "done" }, error: null, cancelled: false });
  assert.equal(await status(), "completed", "a finished run stays finished");
  await put(r, "cli-result.json", { finished_at: ago(MIN), report: { ok: true, stage: "build", build: { final_state: "D6_PAUSED_AFTER_PHASE" } }, error: null, cancelled: false });
  assert.equal(await status(), "running", "paused after a phase, then carried on");
});

test("a turn that works for a long time without news is said again in a log every few minutes", () => {
  const t0 = Date.parse("2026-12-09T10:00:00.000Z");
  const turn: LiveTurnView = { ...(premortem("2026-12-09T10:00:00.000Z") as unknown as LiveTurnView), model: null, doing: null, doing_since: null, written: 0, steps: [], note: null };
  let out = "";
  const p = new LiveWatchPrinter(false);
  for (let s = 0; s <= 900; s++) p.update([turn], t0 + s * 1000, (l) => void (out += l));
  assert.equal(out.split("\n").length - 1, 6, out);
  assert.match(out, /working for 15 min/);
  assert.match(renderLiveLine({ ...turn, purpose: null, role: "builder" }, t0 + 900_000), /^codex-cli \| builder \| 15m 00s \| no output yet \| no output for 900 s$/);
  assert.equal(purposeWords({ purpose: "premortem", about: null }), "Looking for hidden faults");
});
