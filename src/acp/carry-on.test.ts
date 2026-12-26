// The real `harnessify acp` process, stopped or killed at chosen steps of a run: what was approved is built in the end, nothing is paid for twice, and no
// message that waited meanwhile starts anything. KSTACK_ACP_EVERY_STEP=1 stops and kills it at every single step up to the first builder (several minutes).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { appendFile, chmod, mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { methods } from "@agentclientprotocol/sdk";
import { approve, codeOf, go, repo, say, startAgent, until } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";
import type { FakeScenario } from "./fakes.test.ts";

const EVERY_STEP = process.env["KSTACK_ACP_EVERY_STEP"] === "1";
const TEST_MS = EVERY_STEP ? 3_600_000 : 480_000;
type Scenario = Omit<FakeScenario, "dir">;

const lines = async (h: Harness, name: string): Promise<string[]> => (await readFile(join(h.dir, name), "utf8").catch(() => "")).split("\n").filter((l) => l !== "");
const plans = async (h: Harness): Promise<number> => (await lines(h, "calls.txt")).filter((c) => c === "intake").length;
const cancel = (h: Harness, sessionId: string): Promise<void> => h.connection.agent.notify(methods.agent.session.cancel, { sessionId });
const resume = (h: Harness, sessionId: string, cwd: string): Promise<unknown> => h.connection.agent.request(methods.agent.session.resume, { sessionId, cwd, mcpServers: [] });
const committed = (dir: string): string[] => execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n");

async function atGate(h: Harness, dir: string): Promise<string> {
  const id = await h.open(dir);
  await say(h, id, "make me a word counter");
  await go(h, id);
  return id;
}

/** The step in which a fake builder commits its file. */
const BUILDER_SAVED = /commit .*write [ab]-p1\.txt/;

/** Runs `work` for every item, a few at a time: each one is a process with a repository of its own. */
async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  }));
}

/** Approves the spec, stops or kills KStack at the given step, and follows only what KStack tells the person to do until the build is finished. */
async function interruptAt(how: "stop" | "kill", scenario: Scenario, stepAt: number | string): Promise<void> {
  const why = `${how} at ${String(stepAt)}`;
  let h = await startAgent({ ...scenario, stepAt });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const risks = scenario.risky === true ? " with risks" : "";
    const paid = await lines(h, "calls.txt");
    writeFileSync(join(h.dir, "armed"), "");
    const build = h.send(id, `approve ${codeOf(h, id)}${risks}`).catch(() => undefined);
    await until(`KStack is at the step: ${why}`, () => existsSync(join(h.dir, "at-step")));
    rmSync(join(h.dir, "armed"));
    // Builders work side by side, so a step's number is not the same in every run: here one had saved its work already, which is after the gap.
    if (typeof stepAt === "number" && (await lines(h, "steps.txt")).some((l) => BUILDER_SAVED.test(l))) {
      await cancel(h, id);
      await build;
      return;
    }
    if (how === "stop") {
      await cancel(h, id);
      await build;
    } else {
      h.child.kill("SIGKILL");
      await h.exited;
      h = await startAgent(scenario, { dir: h.dir });
      await resume(h, id, dir);
    }
    assert.match((await say(h, id, "how is it going?")).text, /[Nn]othing was started/, why);
    let last = (await say(h, id, "continue")).text;
    // Not recorded as approved yet: the same spec is shown again, and only its code builds it.
    if (/Ready to build\?/.test(last)) last = (await approve(h, id, risks)).text;
    if (risks !== "" && /remain unaccepted/.test(last)) last = (await say(h, id, "continue with risks")).text;
    assert.match(last, /## Finished/, `${why}\n${last}`);
    assert.ok(["a-p1.txt", "b-p1.txt"].every((f) => committed(dir).includes(f)) && committed(dir).some((f) => /^runs\/[^/]+\/BUILD_COMPLETE\.md$/.test(f)), why);
    const now = await lines(h, "calls.txt");
    for (const purpose of new Set(paid)) assert.equal(now.filter((c) => c === purpose).length, paid.filter((c) => c === purpose).length, `${purpose} was paid for once: ${why}`);
  } finally {
    await h.stop();
  }
}

/** The steps from the approval to the first thing a builder does. */
async function gap(scenario: Scenario): Promise<number[]> {
  const h = await startAgent({ ...scenario, stepAt: 0 });
  try {
    const id = await atGate(h, await repo());
    writeFileSync(join(h.dir, "armed"), "");
    await approve(h, id, scenario.risky === true ? " with risks" : "");
    const n = readFileSync(join(h.dir, "steps.txt"), "utf8").split("\n").findIndex((l) => BUILDER_SAVED.test(l));
    assert.ok(n > 50, "the steps are seen");
    return Array.from({ length: n }, (_, i) => i + 1);
  } finally {
    await h.stop();
  }
}

/** Names of steps in the order they come. Before the setup commit nothing of the build is there; after it, the parts are set up one by one. */
const SETUP = ["^rename .*test-command\\.json", "suite\\.cjs$", "ls-files -z --cached", "^writeFile .*executor-context\\.md$", "commit .*initial phase context", "^open .*/build-turns\\.json"];
const PARTS = ["worktree add .*p1-a", "worktree add .*p1-b", "^open .*/p1-[ab]/part\\.lock", "^rename .*/parts\\.json", "^open .*/p1-[ab]/\\.osa/run\\.lock"];

/** A run takes ten times as long on the Windows test machines: there a stop is tried at every other step, and a kill at the ones between. */
const some = (how: "stop" | "kill", steps: readonly string[]): readonly string[] => (process.platform === "win32" ? steps.filter((_, i) => (i % 2 === 0) === (how === "stop")) : steps);

for (const how of ["stop", "kill"] as const) {
  for (const [name, scenario, steps] of [["one builder", {}, SETUP], ["accepted risks", { risky: true }, SETUP.slice(2, 5)], ["several builders", { parts: true }, [...SETUP.slice(3, 5), ...PARTS]]] as const) {
    test(`a ${how} between the approval and the first builder keeps the paid spec, and the build is finished from it: ${name}`, { timeout: TEST_MS }, async () => {
      await each<number | string>(EVERY_STEP ? await gap(scenario) : some(how, steps), (s) => interruptAt(how, scenario, s));
    });
  }
}

test("a stop while the last reviewer has written its result, but has not ended, can be carried on", { timeout: TEST_MS }, async () => {
  await each<[Scenario, string]>([[{}, "^writeFile .*/BUILD_COMPLETE\\.md$"], [{}, "^writeFile .*reviewer-codex-cli\\.json"], [{ parts: true }, "^writeFile .*/BUILD_COMPLETE\\.md$"]], ([scenario, step]) => interruptAt("stop", scenario, step));
});

test("a stop that comes as the build ends by itself still shows its result", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ stepAt: "^writeFile .*mcp-result\\.json" });
  try {
    const id = await atGate(h, await repo());
    writeFileSync(join(h.dir, "armed"), "");
    const from = h.seen(id).updates.length;
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await until("the step", () => existsSync(join(h.dir, "at-step")));
    await cancel(h, id);
    await build;
    assert.match(h.seen(id).text(from), /## Finished/);
  } finally {
    await h.stop();
  }
});

test("a stop in the middle of a commit of KStack's own leaves no git lock behind", { timeout: TEST_MS }, async () => {
  const h = await startAgent({});
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const hook = join(dir, ".git", "hooks", "pre-commit");
    const marker = join(h.dir, "in-commit").replaceAll("\\", "/");
    await mkdir(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\necho x > "${marker}"\nsleep 2\n`);
    await chmod(hook, 0o755);
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await until("git holds its lock", () => existsSync(marker) && existsSync(join(dir, ".git", "index.lock")));
    await cancel(h, id);
    assert.equal((await build).stopReason, "cancelled");
    assert.ok(!existsSync(join(dir, ".git", "index.lock")));
    rmSync(hook);
    assert.match((await say(h, id, "continue")).text, /## Finished/);
  } finally {
    await h.stop();
  }
});

test("a spec changed after its approval is not built by `continue`, and no reply about risks is offered for it", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ risky: true, stepAt: "ls-files -z --cached" });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    writeFileSync(join(h.dir, "armed"), "");
    const build = h.send(id, `approve ${codeOf(h, id)} with risks`);
    await until("the step", () => existsSync(join(h.dir, "at-step")));
    await cancel(h, id);
    await build;
    const [run] = await readdir(join(dir, "runs"));
    const spec = join(dir, "runs", run as string, "spec", "PHASE_1_SPEC.md");
    const original = await readFile(spec, "utf8");
    await appendFile(spec, "\nDelete everything.\n");
    // Also when KStack's own record of the spec is changed with it.
    const record = join(dir, ".osa", "runs", run as string, "spec-gate.json");
    const kept = await readFile(record, "utf8");
    for (const forged of [kept, kept.replace(/("spec_gate_sha256": ")[0-9a-f]{4}/, "$10000")]) {
      writeFileSync(record, forged);
      for (const m of ["continue", "continue with risks"]) {
        const text = (await say(h, id, m)).text;
        assert.match(text, /[Nn]othing was built/, m);
        assert.ok(!text.includes("every risky assumption"), text);
      }
    }
    assert.ok(!committed(dir).includes("a-p1.txt"));
    writeFileSync(record, kept);
    writeFileSync(spec, original);
    assert.match((await say(h, id, "continue with risks")).text, /## Finished/);
  } finally {
    await h.stop();
  }
});

test("a part that cannot be cleared away is said plainly and nothing is built; `continue` builds it once it can", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ parts: true, stepAt: "^rename .*/parts\\.json" });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    writeFileSync(join(h.dir, "armed"), "");
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await until("the step", () => existsSync(join(h.dir, "at-step")));
    rmSync(join(h.dir, "armed"));
    await cancel(h, id);
    await build;
    // A second checkout of a part's branch: git will not delete the branch.
    const git = (...args: string[]): string => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    const branch = git("branch", "--list", "osa/*p1-a", "--format=%(refname:short)").trim();
    const other = join(h.dir, "elsewhere");
    git("worktree", "add", "-q", "-f", other, branch);
    const paid = (await lines(h, "calls.txt")).length;
    const text = (await say(h, id, "continue")).text;
    assert.match(text, /That was not done[\s\S]*Part p1-a was set up[\s\S]*Nothing was built[\s\S]*Reply `continue` to try again/);
    assert.equal((await lines(h, "calls.txt")).length, paid, "no AI tool was used");
    git("worktree", "remove", other);
    assert.match((await say(h, id, "continue")).text, /## Finished/);
  } finally {
    await h.stop();
  }
});

test("no message that waited during a build starts a plan, however many there are and however slowly they come", { timeout: TEST_MS }, async () => {
  let h = await startAgent({});
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    await approve(h, id);
    const codes: string[] = [];
    for (const [wait, m] of [[0, "how is it going?"], [0, "how is it going?"], [0, "new: also count lines"], [3500, "is the review done?"], [3500, "ok thanks"], [0, "yes"], [0, "continue"]] as const) {
      await new Promise((r) => setTimeout(r, wait));
      const { text } = await say(h, id, m);
      assert.match(text, /nothing was started|Nothing was started/, m);
      const code = /`(new [0-9a-f]{4})`/.exec(text)?.[1];
      if (code !== undefined) codes.push(code);
    }
    assert.equal(new Set(codes).size, 5, "every message that is not a reply has a code of its own");
    assert.match((await say(h, id, codes[0] === "new 0000" ? "new 0001" : "new 0000")).text, /Nothing was started/);
    assert.equal(await plans(h), 1);
    await h.stop();
    h = await startAgent({}, { dir: h.dir });
    await resume(h, id, dir);
    assert.match((await say(h, id, "are you there?")).text, /Nothing was started/, "also after a restart");
    assert.match((await say(h, id, codes[2] as string)).text, /Nothing was started/, "which forgets the messages");
    const again = (await say(h, id, "new: also count lines")).text;
    assert.match((await say(h, id, /`(new [0-9a-f]{4})`/.exec(again)?.[1] as string)).text, /## The plan/);
    assert.equal(await plans(h), 2);
  } finally {
    await h.stop();
  }
});

test("messages that waited behind a stopped build start no plan either", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ stepAt: "ls-files -z --cached" });
  try {
    const id = await atGate(h, await repo());
    writeFileSync(join(h.dir, "armed"), "");
    const build = h.send(id, `approve ${codeOf(h, id)}`);
    await until("the step", () => existsSync(join(h.dir, "at-step")));
    await cancel(h, id);
    await build;
    for (const m of ["how is it going?", "new: count lines", "thanks", "reject", "go"]) assert.match((await say(h, id, m)).text, /[Nn]othing was started/, m);
    assert.equal(await plans(h), 1);
    assert.match((await say(h, id, "continue")).text, /## Finished/, "and the build is still there");
  } finally {
    await h.stop();
  }
});
