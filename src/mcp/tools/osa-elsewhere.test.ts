// What osa_status, `harnessify status` and the refusals say about a run that another process has, waiting or working, and about one a terminal finished: true,
// in words that need no knowledge of processes, and never with a call that is then refused. The other process is a real one. Fake providers only.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { runHarnessify } from "../../cli/harnessify/index.ts";
import { defaultResume, runForeground } from "../../cli/harnessify/control.ts";
import { OsaConfig } from "../../domain/osa-config.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../../osa/fixtures.test.ts";
import { runOsaCommand } from "../../osa/pipeline.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { forgetJobsAsIfRestarted, openElsewhere, osaRunStatus, planOsaRun, startOsaBuild, startOsaSpec } from "./osa.ts";
import type { OsaToolDeps } from "./osa.ts";

const RUN = "4d4d4d4d-4d4d-4d4d-8d4d-4d4d4d4d4d4d";
const OWNER = new URL("../../osa/run-owner.ts", import.meta.url).href;

function deps(repoDir: string): OsaToolDeps {
  const runDispatchFn = (async (rc: { spec_path: string; phase: number; is_final_phase: boolean }) => {
    const dir = rc.spec_path.slice(0, rc.spec_path.lastIndexOf("/") + 1);
    await mkdir(`${repoDir}/${dir}`, { recursive: true });
    await writeFile(rc.is_final_phase ? `${repoDir}/BUILD_COMPLETE.md` : `${repoDir}/${dir}PHASE_${String(rc.phase + 1)}_SPEC.md`, "x\n", "utf8");
    return { ok: true, exitCode: 0, turns: [], halt: null, problems: [], warnings: [] };
  }) as never;
  return {
    pipeline: {
      config: OsaConfig.parse({ agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } } }),
      textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop"), note: null },
      drive: { runDispatchFn },
    },
  };
}

/** Another process that has the run until it is told to end. */
async function openIn(t: TestContext, place: "terminal" | "mcp" | "chat", folder: string): Promise<(() => Promise<void>) & { readonly pause: () => unknown; readonly wake: () => unknown }> {
  const code = `const o = await import(${JSON.stringify(OWNER)}); o.runsAreOpenIn?.(${JSON.stringify(place)}); const f = ${JSON.stringify(folder)}; await o.takeRun(f, await o.lookAtRun(f)); console.log("ready"); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => child.kill("SIGKILL"));
  await once(child.stdout, "data");
  const close = async (): Promise<void> => {
    child.kill("SIGKILL");
    await once(child, "exit");
  };
  return Object.assign(close, { pause: () => child.kill("SIGSTOP"), wake: () => child.kill("SIGCONT") });
}

async function harnessify(repoDir: string, verb: "status" | "resume", runId: string): Promise<string> {
  let said = "";
  const to = { write: (s: string) => void (said += s) };
  await runHarnessify([verb, runId], { runsDir: `${repoDir}/.osa/runs`, pollIntervalMs: 10, now: () => Date.now(), out: to, err: to, runFlow: () => Promise.resolve(0), resume: (id, opts) => defaultResume(repoDir, `${repoDir}/.osa/runs`, id, opts, to, deps(repoDir)), cancel: () => Promise.resolve(1), hostName: hostname, notify: () => Promise.resolve(), notifyConfig: false });
  return said;
}

test("a run open somewhere else: every answer says where, and what to do there, and advises no call", { timeout: 360_000 }, async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const d = deps(repo);
  const plan = await planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, d);
  const go = { repo_dir: repo, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" as const };
  const folder = `${repo}/.osa/runs/${plan.run_id}`;
  const status = async (): Promise<{ state: string; stage: string; message: string; spec_sha256: string | null }> => {
    const s = await osaRunStatus({ repo_dir: repo, run_id: plan.run_id }, d);
    assert.ok(!("refusal" in s), JSON.stringify(s));
    return s;
  };
  assert.ok(!("refusal" in (await startOsaSpec(go, d))));
  while ((await status()).state !== "awaiting_confirmation") await new Promise((r) => setTimeout(r, 50));
  const sha = (await status()).spec_sha256 as string;
  forgetJobsAsIfRestarted();
  const build = { repo_dir: repo, run_id: plan.run_id, spec_sha256: sha, decision: "lock" as const };

  const everyAnswer = async (): Promise<string[]> => {
    const s = await status();
    assert.equal(s.state, "running", s.message);
    assert.equal(s.spec_sha256, null, "nothing to approve it with from here");
    const [a, b] = [await startOsaSpec(go, d), await startOsaBuild(build, d)];
    assert.ok("refusal" in a && "refusal" in b);
    return [s.message, a.refusal, b.refusal, await harnessify(repo, "status", plan.run_id), await harnessify(repo, "resume", plan.run_id)];
  };
  const noCall = /call osa_|harnessify resume|osa_build|osa_spec/;

  const closeTerminal = await openIn(t, "terminal", folder);
  for (const said of await everyAnswer()) {
    assert.match(said, /open in a terminal window on this computer.*waits there for your answer.*Give the answer there.*close that window/s);
    assert.doesNotMatch(said, noCall);
  }
  await closeTerminal();
  assert.equal((await status()).state, "awaiting_confirmation", "closed there, it can be approved here");
  assert.match(await harnessify(repo, "status", plan.run_id), /Nobody works on this run now/);

  await appendFile(`${folder}/events.jsonl`, `${JSON.stringify({ schema_version: 1, at: new Date().toISOString(), run_id: plan.run_id, event: "build_started", data: {} })}\n`, "utf8");
  const closeTool = await openIn(t, "mcp", folder);
  for (const said of await everyAnswer()) {
    assert.match(said, /open in an AI tool that uses Harnessify.*is being worked on there/s);
    assert.doesNotMatch(said, /waits there for your answer/);
    assert.doesNotMatch(said, noCall);
  }
  await closeTool();
  if (process.platform !== "win32") {
    const paused = await openIn(t, "terminal", folder);
    paused.pause();
    for (const said of await everyAnswer()) {
      assert.match(said, /open in a terminal window on this computer, but its process \d+ has given no sign of life.*may be paused.*Go back to that window and type `fg`.*close that window.*`kill -9 \d+`/s);
      assert.doesNotMatch(said, noCall);
      assert.doesNotMatch(said, /Nobody works on this run/);
    }
    paused.wake();
    for (const said of await everyAnswer()) assert.match(said, /is being worked on there/, "it still has its run, and goes on");
    await paused();
  }
  const after = await status();
  assert.equal(after.state, "interrupted");
  assert.match(after.message, /call osa_build/);
  assert.match(await harnessify(repo, "status", plan.run_id), new RegExp(`Nobody works on this run now.*harnessify resume ${plan.run_id}`, "s"));
  assert.match(await harnessify(repo, "resume", plan.run_id), /build is carried on/, "and the command it names is taken");
});

test("a silent process that may be another program by now: the person is told which file ends the wait", () => {
  const said = openElsewhere(RUN, { number: 3, heldBy: "process 7", openIn: "a terminal window on this computer", silent: { pid: 7, file: "/p/owner.3.json" } }, false);
  assert.match(said, /another program may have its number 7 now.*delete the file \/p\/owner\.3\.json and try again/);
  assert.doesNotMatch(said, /kill/, "it could be a stranger's");
});

test("a run that a terminal finished is shown as finished, and neither built, planned nor dropped again", { timeout: 360_000 }, async (t) => {
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const d = deps(repo);
  const report = await runForeground({ runsDir: `${repo}/.osa/runs`, runId: RUN, pid: process.pid, host: hostname(), pollIntervalMs: 200, err: { write: () => undefined }, now: () => new Date(), run: () => runOsaCommand({ prompt: "make a word counter", files: [], repoDir: repo, yes: true, json: false, build: true }, { ...d.pipeline, runId: RUN, interactive: false }) });
  assert.equal(report.ok, true, report.problems.join(" "));
  const s = await osaRunStatus({ repo_dir: repo, run_id: RUN }, d);
  assert.ok(!("refusal" in s));
  assert.equal(s.state, "finished", s.message);
  assert.ok(s.summary_markdown !== null && s.report !== null);
  const request = JSON.parse(await readFile(`${repo}/.osa/runs/${RUN}/plan-request.json`, "utf8")) as { plan_sha256: string };
  const gate = JSON.parse(await readFile(`${repo}/.osa/runs/${RUN}/spec-gate.json`, "utf8")) as { spec_gate_sha256: string };
  for (const decision of ["go", "cancel"] as const) {
    const r = await startOsaSpec({ repo_dir: repo, run_id: RUN, plan_sha256: request.plan_sha256, decision }, d);
    assert.ok("refusal" in r);
    assert.match(r.refusal, /is finished\. Nothing was started/);
  }
  const b = await startOsaBuild({ repo_dir: repo, run_id: RUN, spec_sha256: gate.spec_gate_sha256, decision: "lock" }, d);
  assert.ok("refusal" in b);
  assert.match(b.refusal, /is finished\. Nothing was started/);
});
