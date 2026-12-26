// Who may work on a run or in a folder: the real `harnessify acp` process against a terminal and an MCP client that want the same run, and after a stop, a kill
// and a restart of the computer, when what the chat itself left behind must not keep it out.

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { methods } from "@agentclientprotocol/sdk";
import { defaultResume } from "../cli/harnessify/control.ts";
import { osaRunStatus, startOsaBuild, startOsaSpec, waitForJobs } from "../mcp/tools/osa.ts";
import { lookAtRun, takeRun } from "../osa/run-owner.ts";
import { alive, atGate, cancel, codeOf, folderIsFree, git, goOf, hangingPids, killAndReopen, repo, runOf, say, startAgent, takeOff, until } from "./client-kit.test.ts";
import { fakeToolDeps } from "./fakes.test.ts";

const TEST_MS = 480_000;
const NOT_IN_A_CHAT = /\bosa_(?:plan|spec|build|cancel|status)\b|harnessify (?:resume|run)|accept_cut_off_head/;
const built = (dir: string): boolean => {
  const files = git(dir, "ls-files").split("\n");
  // A finished run keeps its marker with its own files.
  return ["a-p1.txt", "b-p1.txt"].every((f) => files.includes(f)) && files.some((f) => /^runs\/[^/]+\/BUILD_COMPLETE\.md$/.test(f));
};

test("after a restart of the computer, a process number that another program has now blocks neither the folder nor the run", { timeout: TEST_MS }, async () => {
  let h = await startAgent({});
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const code = codeOf(h, id);
    await h.stop();
    // `born`: the program that has the number now did not begin when KStack did.
    const inUse = { pid: process.pid, host: hostname(), born: "1" };
    // The lock file of earlier versions, too.
    await writeFile(join(dir, ".osa", "acp", "folder.lock"), JSON.stringify({ ...inUse, runId: await runOf(dir), acquiredAt: "2026-01-01T00:00:00.000Z" }));
    for (const folder of [join(dir, ".osa", "acp", "folder"), join(dir, ".osa", "runs", await runOf(dir))]) {
      const last = (await readdir(folder).catch(() => [])).filter((n) => /^owner\.\d+\.json$/.test(n)).sort().at(-1);
      if (last !== undefined) await writeFile(join(folder, last), JSON.stringify({ ...JSON.parse(await readFile(join(folder, last), "utf8")) as object, ...inUse }));
    }
    h = await startAgent({}, { dir: h.dir });
    await h.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
    assert.match((await say(h, id, `approve ${code}`)).text, /## Finished/);
  } finally {
    await h.stop();
  }
});

/** The two other ways to a run, in this process: `harnessify resume`, and the functions behind the MCP tools. Each answer says whether it was refused. */
async function others(dir: string, run: string): Promise<Record<string, string>> {
  const deps = await fakeToolDeps({ dir: await mkdtemp(join(tmpdir(), "kstack-other-")) });
  const status = await osaRunStatus({ repo_dir: dir, run_id: run }, deps);
  assert.ok(!("refusal" in status));
  const request = JSON.parse(await readFile(join(dir, ".osa", "runs", run, "plan-request.json"), "utf8")) as { plan_sha256: string };
  const record = JSON.parse(await readFile(join(dir, ".osa", "runs", run, "spec-gate.json"), "utf8")) as { spec_gate_sha256: string };
  let said = "";
  const code = await defaultResume(dir, join(dir, ".osa", "runs"), run, { acceptRisky: false }, { write: (t: string) => { said += t; return true; } } as never, deps);
  const spec = await startOsaSpec({ repo_dir: dir, run_id: run, plan_sha256: request.plan_sha256, decision: "go" }, deps);
  const build = await startOsaBuild({ repo_dir: dir, run_id: run, spec_sha256: record.spec_gate_sha256, decision: "lock" }, deps);
  return { terminal: code === 0 ? "worked" : said, spec: "refusal" in spec ? spec.refusal : "worked", build: "refusal" in build ? build.refusal : "worked" };
}

test("while a chat has a run, waiting or building, a terminal and an MCP client are refused it; after a stop and a kill the chat has it at once", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ hang: "turn-once" });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const run = await runOf(dir);
    for (const [way, answer] of Object.entries(await others(dir, run))) assert.match(answer, /already being carried on by process \d+/, `waiting: ${way}`);
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await hangingPids(h.dir);
    for (const [way, answer] of Object.entries(await others(dir, run))) assert.match(answer, /already being carried on by process \d+/, `building: ${way}`);
    assert.ok(!built(dir));
    await cancel(h, id);
    await build;
    const again = h.send(id, "continue");
    void again.catch(() => undefined);
    await until("the build goes on", () => /The build has started/.test(h.seen(id).text().split("Cancelled.").at(-1) as string));
    const from = Date.now();
    h = await killAndReopen(h, id, dir);
    const text = (await say(h, id, "continue")).text;
    assert.doesNotMatch(text, /already being carried on|Another KStack chat/);
    assert.ok(Date.now() - from < 120_000);
    if (/To take them off/.test(text)) {
      for (const c of takeOff(text)) execSync(c, { stdio: "ignore" });
      await say(h, id, "continue");
    }
    assert.ok(built(dir), text);
  } finally {
    await h.stop();
  }
});

test("a run ends when another process has taken its folder", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ hang: "turn" });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const build = say(h, id, `approve ${codeOf(h, id)}`);
    const pids = await hangingPids(h.dir);
    const claims = join(dir, ".osa", "acp", "folder");
    const last = Math.max(...(await readdir(claims)).map((n) => Number(/^owner\.(\d+)\.json$/.exec(n)?.[1] ?? 0)));
    await writeFile(join(claims, `owner.${String(last + 1)}.json`), JSON.stringify({ pid: process.pid, host: hostname(), process: "another", since: "2026-01-01T00:00:00.000Z" }));
    await until("the builder is stopped", () => pids.every((p) => !alive(p)), 20_000);
    assert.match((await build).text, /Stopped before the end|has ended/);
  } finally {
    await h.stop();
  }
});

test("a stop while KStack looks whether the folder is free does not keep the folder", { timeout: TEST_MS }, async () => {
  const h = await startAgent({});
  try {
    const dir = await repo();
    const id = await h.open(dir);
    await say(h, id, "make me a word counter");
    const claims = join(dir, ".osa", "acp", "folder");
    await mkdir(claims, { recursive: true });
    const left = { pid: process.pid, host: hostname(), process: "another", since: "2026-01-01T00:00:00.000Z" };
    await writeFile(join(claims, "owner.1.json"), JSON.stringify(left));
    const research = h.send(id, goOf(h, id));
    await new Promise((r) => setTimeout(r, 1_000));
    await cancel(h, id);
    assert.equal((await research).stopReason, "cancelled");
    // The look goes on. When it finds the folder free, the claim it makes must be given back.
    await writeFile(join(claims, "owner.1.json"), JSON.stringify({ released: true }));
    await until("the claim was made", async () => (await readdir(claims)).includes("owner.2.json"), 20_000);
    await until("it was given back", () => folderIsFree(dir), 10_000);
  } finally {
    await h.stop();
  }
});

test("a run another process works on is not touched by the chat, which says so; its end is told in the chat", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ stepAt: "ls-files -z --cached" });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const run = await runOf(dir);
    writeFileSync(join(h.dir, "armed"), "");
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await until("the step", () => existsSync(join(h.dir, "at-step")));
    await cancel(h, id);
    await build;
    const folder = join(dir, ".osa", "runs", run);
    const other = await takeRun(folder, await lookAtRun(folder));
    assert.ok(other !== null);
    const records = async (): Promise<string> => JSON.stringify([(await readdir(folder)).sort(), git(dir, "rev-parse", "HEAD")]);
    const before = await records();
    const refused = (await say(h, id, "continue")).text;
    assert.match(refused, /already being carried on by process \d+/);
    assert.doesNotMatch(refused, NOT_IN_A_CHAT);
    assert.equal(await records(), before, "nothing of the run was changed");
    await other.release();
    await until("the chat gave the folder back", () => folderIsFree(dir));

    // Now that process carries the run on to its end.
    const deps = await fakeToolDeps({ dir: await mkdtemp(join(tmpdir(), "kstack-other-")) });
    const status = await osaRunStatus({ repo_dir: dir, run_id: run }, deps);
    assert.ok(!("refusal" in status));
    const started = await startOsaBuild({ repo_dir: dir, run_id: run, spec_sha256: status.spec_sha256 as string, decision: "lock" }, deps);
    assert.ok(!("refusal" in started), JSON.stringify(started));
    await waitForJobs();
    assert.match((await say(h, id, "continue")).text, /The run has ended|## (?:Finished|Stopped)/);
  } finally {
    await h.stop();
  }
});
