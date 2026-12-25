// A process that lost its run (it was paused, and another one took the run over) stops, records nothing and takes no approval; one that ends gives its run
// back at once. For the server (osa_spec, osa_build) and for a terminal. "Another one" is the next owner file, which is all it leaves. Fake providers only.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { defaultResume, runForeground } from "../cli/harnessify/control.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { isWaitingAtGate, osaRunStatus, planOsaRun, runningJobs, startOsaBuild, startOsaSpec, waitForJobs } from "../mcp/tools/osa.ts";
import type { OsaToolDeps } from "../mcp/tools/osa.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { currentRunCancelled } from "../util/exec.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "./fixtures.test.ts";
import { lookAtRun } from "./run-owner.ts";

const until = async (what: string, ok: () => boolean): Promise<void> => {
  for (let i = 0; !ok(); i++) {
    assert.ok(i < 1_200, `waited too long for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
/** What another process leaves when it takes the run over. */
async function takenOver(folder: string): Promise<void> {
  const highest = Math.max(0, ...(await readdir(folder)).map((n) => Number(/^owner\.(\d+)\.json$/.exec(n)?.[1] ?? 0)));
  await writeFile(join(folder, `owner.${String(highest + 1)}.json`), JSON.stringify({ pid: 1, host: "elsewhere", process: "another", since: "now" }), "utf8");
}
const lastOwner = async (folder: string): Promise<unknown> => JSON.parse(await readFile(join(folder, (await readdir(folder)).filter((n) => /^owner\.\d+\.json$/.test(n)).sort().at(-1) as string), "utf8"));

async function planned(t: TestContext, wrap: (call: TextCall) => TextCall = (c) => c): Promise<{ d: OsaToolDeps; go: Parameters<typeof startOsaSpec>[0]; folder: string; repo: string }> {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const d: OsaToolDeps = {
    pipeline: {
      config: OsaConfig.parse({ agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }),
      textCall: wrap(fakeModel({ prd: samplePrd({ risky: false }) }).call),
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
      drive: { runDispatchFn: (() => assert.fail("nothing may be built")) as never },
    },
  };
  const plan = await planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, d);
  return { d, repo, go: { repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, folder: `${repo}/.osa/runs/${plan.run_id}` };
}

test("a server whose run was taken over while it worked is stopped, and records no result", { timeout: 120_000 }, async (t) => {
  let working = false;
  let stopped = false;
  // A model call that lasts until the run is stopped, as a real one does (it is a child process, which the stop ends).
  const r = await planned(t, (call) => async (provider, req, purpose) => {
    if (purpose !== "spec") return call(provider, req, purpose);
    working = true;
    await until("the stop", () => currentRunCancelled());
    stopped = true;
    throw new Error("stopped");
  });
  assert.ok(!("refusal" in (await startOsaSpec(r.go, r.d))));
  await until("the spec call", () => working);
  await takenOver(r.folder);
  await waitForJobs();
  assert.ok(stopped);
  assert.ok(!existsSync(join(r.folder, "mcp-result.json")), "what the run came to is the other process's to record");
});

test("an approval is not taken once the run was taken over, also right after it; the wait ends and nothing is recorded", { timeout: 120_000 }, async (t) => {
  const r = await planned(t);
  assert.ok(!("refusal" in (await startOsaSpec(r.go, r.d))));
  await until("the approval", () => isWaitingAtGate(r.go.run_id));
  const s = await osaRunStatus({ repo_dir: r.repo, run_id: r.go.run_id }, r.d);
  assert.ok(!("refusal" in s) && s.spec_sha256 !== null);
  await takenOver(r.folder);
  const b = await startOsaBuild({ repo_dir: r.repo, run_id: r.go.run_id, spec_sha256: s.spec_sha256, decision: "lock" }, r.d);
  assert.ok("refusal" in b, JSON.stringify(b));
  assert.match(b.refusal, /already being carried on by another process/);
  await waitForJobs();
  assert.deepEqual(runningJobs(), []);
  assert.ok(!existsSync(join(r.folder, "mcp-result.json")));
  assert.doesNotMatch(await readFile(join(r.folder, "events.jsonl"), "utf8"), /"build_started"/);
});

test("a server gives its run back when the job ends", { timeout: 120_000 }, async (t) => {
  const r = await planned(t, (call) => (provider, req, purpose) => (purpose === "spec" ? Promise.reject(new Error("boom")) : call(provider, req, purpose)));
  assert.ok(!("refusal" in (await startOsaSpec(r.go, r.d))));
  await waitForJobs();
  assert.deepEqual(await lastOwner(r.folder), { released: true });
});

test("a first run in a terminal has its run while it works, gives it back, and stops without a result when it loses it", { timeout: 120_000 }, async (t) => {
  const runsDir = await mkdtemp(join(tmpdir(), "osa-first-run-"));
  t.after(() => rm(runsDir, { recursive: true, force: true }));
  const base = { runsDir, pid: process.pid, host: hostname(), pollIntervalMs: 200, err: { write: () => undefined }, now: () => new Date() };
  const during = await runForeground({ ...base, runId: "a", run: async () => (await lookAtRun(join(runsDir, "a"))).heldBy });
  assert.equal(during, "this process");
  assert.deepEqual(await lastOwner(join(runsDir, "a")), { released: true });
  let stopped = false;
  await assert.rejects(runForeground({ ...base, runId: "b", run: async (abort) => {
    await takenOver(join(runsDir, "b"));
    await until("the stop", () => abort.signal.aborted);
    stopped = true;
    return "a report";
  } }), /taken over by another process/);
  assert.ok(stopped);
  assert.ok(!existsSync(join(runsDir, "b", "cli-result.json")));
});

test("a command that waits longer than three seconds for an owner that gives no sign of life says so on the screen", { timeout: 120_000 }, async (t) => {
  const r = await planned(t);
  // As a restart of the computer leaves it: the process number belongs to another program now.
  await writeFile(join(r.folder, "owner.1.json"), JSON.stringify({ pid: process.ppid, host: hostname(), process: "another", since: "now" }), "utf8");
  const from = Date.now();
  const said: string[] = [];
  let after = 0;
  await defaultResume(r.repo, `${r.repo}/.osa/runs`, r.go.run_id, { acceptRisky: false }, { write: (c) => void (said.push(c) === 1 && (after = Date.now() - from)) }, r.d);
  assert.match(said[0] ?? "", /^Checking whether another window or program still works on this run\. This can take half a minute\.\n$/);
  assert.ok(after < 15_000, String(after));
  assert.equal(said.filter((s) => s.startsWith("Checking")).length, 1);
});

test("`harnessify resume` looks at the owner before it writes anything", { timeout: 120_000 }, async (t) => {
  const r = await planned(t);
  await writeFile(join(r.folder, "owner.1.json"), JSON.stringify({ pid: 1, host: "elsewhere", process: "another", since: "now", place: "terminal" }), "utf8");
  // The folder is removed before this timer is cleared (the hooks run in the order they were given), so a late touch finds nothing.
  const touches = setInterval(() => void utimes(join(r.folder, "owner.1.json"), new Date(), new Date()).catch(() => undefined), 300);
  t.after(() => clearInterval(touches));
  await rm(join(r.folder, "plan-request.json"));
  let said = "";
  assert.equal(await defaultResume(r.repo, `${r.repo}/.osa/runs`, r.go.run_id, { acceptRisky: false }, { write: (c) => void (said += c) }, r.d), 1);
  assert.match(said, /open in a terminal window on the computer "elsewhere"/);
  assert.ok(!existsSync(join(r.folder, "plan-request.json")));
});
