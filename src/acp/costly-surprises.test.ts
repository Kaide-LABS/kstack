// Two surprises that cost money, played through the real `acp` command with fake AI tools: research beyond the limit that was set, and a build that goes on
// with another model than the approved one after a stop or a crash.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { TEST_MS, approve, atGate, cancel, hangingPids, killAndReopen, repo, runOf, say, go, startAgent } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";

const CHEAP = "claude-sonnet-5-6";
const DEAR = "claude-opus-5-6";
const DOCS = Array.from({ length: 12 }, (_, i) => `Library${String(i)}`);

const lines = async (h: { readonly dir: string }, file: string): Promise<string[]> => (existsSync(join(h.dir, file)) ? (await readFile(join(h.dir, file), "utf8")).split("\n").filter((l) => l !== "") : []);
const turns = async (h: { readonly dir: string }): Promise<string[]> => (await lines(h, "models.txt")).filter((l) => l.startsWith("turn-"));

/** The person's own settings: Opus plans and reviews, Sonnet builds, all with one tool. */
async function ownConfig(over: Record<string, unknown> = {}, suite = 'console.log("# pass 1");\n'): Promise<Record<string, unknown>> {
  const file = join(await mkdtemp(join(tmpdir(), "kstack-costly-")), "suite.cjs");
  await writeFile(file, suite);
  const claude = (model: string) => ({ provider: "claude-code", model });
  return {
    roles: { planner: claude(DEAR), builder: claude(CHEAP), reviewer: claude(DEAR), researcher: claude(CHEAP), crossChecker: claude(DEAR) },
    agents: { application: false }, premortem: { mode: "off" }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: [process.execPath, file] },
    ...over,
  };
}

test("research.maxItems covers documentation too: the chat says what is read and what is not before anything is paid for, only that is read, and the summary says it", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  const h = await startAgent({ docs: DOCS, ownConfig: await ownConfig({ research: { maxItems: 2 } }) });
  try {
    const id = await h.open(dir);
    const plan = (await say(h, id, "make me a word counter")).text;
    assert.match(plan, /Looked up before the spec is written:[\s\S]*Research reads 2 topics, and each one costs money\.[^\n]*Documentation: Library0\./);
    assert.match(plan, /Research is limited to 2 of 1[34] planned topics \(research\.maxItems is 2\)\. Not read: [^\n]*Library1 \(documentation\); [^\n]*Library11 \(documentation\)/);
    assert.equal(plan.split("Research is limited to").length, 2, "said once");
    assert.deepEqual((await lines(h, "calls.txt")).filter((c) => c.startsWith("research:")), [], "nothing was read yet");
    await go(h, id);
    const read = (await lines(h, "calls.txt")).filter((c) => c.startsWith("research:"));
    assert.equal(read.length, 2, read.join());
    assert.ok(read.includes("research:docs-library0"), "documentation has a place");
    assert.match((await approve(h, id)).text, /## Finished/);
    assert.match(await readFile(join(dir, "runs", await runOf(dir), "summary.md"), "utf8"), /How it was checked[\s\S]*Research is limited to 2 of 1[34] planned topics/);
  } finally {
    await h.stop();
  }
});

for (const older of [false, true]) {
  test(`a build stopped in its first turn goes on with the approved models: first turn, second turn, fix turn and review${older ? " (a run from before its settings were kept)" : ""}`, { timeout: TEST_MS }, async () => {
    const dir = await repo();
    // The tests fail once, after a builder wrote its file, so a fix turn runs.
    const suite = 'const fs = require("node:fs"); const m = __filename + ".failed";\nif (fs.existsSync("b-p1.txt") && !fs.existsSync(m)) { fs.writeFileSync(m, "x"); console.error("not ok 1 - counts words"); process.exit(1); }\nconsole.log("# pass 1");\n';
    const h = await startAgent({ hang: "turn-once", ownConfig: await ownConfig({}, suite) });
    try {
      const id = await atGate(h, dir);
      const build = approve(h, id);
      await hangingPids(h.dir);
      await cancel(h, id);
      assert.equal((await build).stop, "cancelled");
      if (older) await rm(join(dir, ".osa", "runs", await runOf(dir), "role-settings.json"), { force: true });
      assert.match((await say(h, id, "continue")).text, /## Finished/);
      const ran = await turns(h);
      assert.deepEqual(ran, [`turn-executor claude-code ${CHEAP}`, `turn-executor claude-code ${CHEAP}`, `turn-executor claude-code ${CHEAP}`, `turn-reviewer claude-code ${DEAR}`]);
      const events = await readFile(join(dir, ".osa", "runs", await runOf(dir), "events.jsonl"), "utf8");
      assert.match(events, /"event":"build_turn_resumed"[^\n]*"reopened":true/, "its conversation goes on as well");
    } finally {
      await h.stop();
    }
  });
}

test("after a crash, a build whose model is gone stops and says so, on no other model; once the model is back it goes on", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  const config = await ownConfig();
  let h: Harness = await startAgent({ hang: "turn-once", hangAt: 2, ownConfig: config });
  try {
    const id = await atGate(h, dir);
    void approve(h, id).catch(() => undefined);
    const pids = await hangingPids(h.dir);
    h = await killAndReopen(h, id, dir, { ownConfig: config, noSuchModels: [CHEAP] }, pids);
    const stopped = (await say(h, id, "continue")).text;
    assert.match(stopped, /The AI model this work was approved with is not available to your account/);
    assert.match(stopped, /no other model took over the work/);
    assert.deepEqual(await turns(h), [`turn-executor claude-code ${CHEAP}`], "only the turn before the crash ran");
    h = await killAndReopen(h, id, dir, { ownConfig: config });
    assert.match((await say(h, id, "continue")).text, /## Finished/);
    assert.deepEqual((await turns(h)).slice(1), [`turn-executor claude-code ${CHEAP}`, `turn-reviewer claude-code ${DEAR}`]);
  } finally {
    await h.stop();
  }
});

test("a stopped part of a phase built in parts goes on with the approved model", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  const work = await mkdtemp(join(tmpdir(), "kstack-acp-"));
  // The seats name no model here: the person gave one for each tool.
  const { roles: _roles, ...config } = await ownConfig({ providers: { pair: ["codex-cli", "claude-code"], modelOverrides: { "codex-cli": "gpt-cheap", "claude-code": CHEAP } }, build: { parallel: { enabled: true, partReviewers: false, worktreeRoot: join(work, "parts") } } });
  const h = await startAgent({ hang: "turn-once", parts: true, ownConfig: config }, { dir: work });
  try {
    const id = await atGate(h, dir);
    const build = approve(h, id);
    await hangingPids(h.dir);
    await cancel(h, id);
    await build;
    assert.ok((await readdir(join(work, "parts"))).length > 0, "it was built in parts");
    assert.match((await say(h, id, "continue")).text, /## Finished/);
    const ran = await turns(h);
    assert.ok(ran.filter((t) => t.startsWith("turn-executor")).length >= 2, ran.join());
    assert.deepEqual([...new Set(ran)].sort(), [`turn-executor claude-code ${CHEAP}`, "turn-executor codex-cli gpt-cheap", "turn-reviewer codex-cli gpt-cheap"]);
  } finally {
    await h.stop();
  }
});

test("AI tools KStack picked itself stay the ones the plan was shown with: when one is gone after a crash, the run stops and says so, and nothing is built by the other", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  const { roles: _roles, ...config } = await ownConfig();
  let h: Harness = await startAgent({ ownConfig: config });
  try {
    const id = await atGate(h, dir);
    h = await killAndReopen(h, id, dir, { ownConfig: config, signedOut: ["codex-cli"] });
    const stopped = (await approve(h, id)).text;
    assert.match(stopped, /planned with claude-code and codex-cli, and now this does not answer: codex-cli \(not signed in\)/);
    assert.deepEqual(await turns(h), []);
    h = await killAndReopen(h, id, dir, { ownConfig: config });
    await say(h, id, "continue");
    assert.match((await approve(h, id)).text, /## Finished/, "the research and the spec were not lost");
    assert.equal((await lines(h, "calls.txt")).filter((c) => c === "spec").length, 1);
    assert.deepEqual([...new Set((await turns(h)).map((t) => t.split(" ")[1]))].sort(), ["claude-code", "codex-cli"]);
  } finally {
    await h.stop();
  }
});

/** Seats that name no model: the person gave one for each tool, as `providers.modelOverrides`. */
async function perToolConfig(): Promise<Record<string, unknown>> {
  const { roles: _roles, ...config } = await ownConfig({ providers: { pair: ["codex-cli", "claude-code"], modelOverrides: { "codex-cli": "gpt-cheap", "claude-code": CHEAP } } });
  return config;
}

const PER_TOOL = ["turn-executor codex-cli gpt-cheap", `turn-executor claude-code ${CHEAP}`, "turn-reviewer codex-cli gpt-cheap"];

/** A build with models per tool, stopped in its turn `hangAt`, then made into the record an older KStack left: no role-settings.json. */
async function stoppedOldRun(hangAt: number): Promise<{ h: Harness; id: string; dir: string; runDir: string }> {
  const dir = await repo();
  const h = await startAgent({ hang: "turn-once", hangAt, ownConfig: await perToolConfig() });
  const id = await atGate(h, dir);
  const build = approve(h, id);
  await hangingPids(h.dir);
  await cancel(h, id);
  await build;
  const runDir = join(dir, ".osa", "runs", await runOf(dir));
  await rm(join(runDir, "role-settings.json"));
  return { h, id, dir, runDir };
}

for (const [hangAt, where] of [[1, "its first builder turn"], [2, "its second builder turn"], [3, "its review"]] as const) {
  test(`an older run with models per tool, stopped in ${where}, goes on with the right models`, { timeout: TEST_MS }, async () => {
    const { h, id } = await stoppedOldRun(hangAt);
    try {
      assert.match((await say(h, id, "continue")).text, /## Finished/);
      assert.deepEqual(await turns(h), PER_TOOL);
    } finally {
      await h.stop();
    }
  });
}

test("an older run whose record does not tell which model wrote the first turn is still refused, and no model takes a turn", { timeout: TEST_MS }, async () => {
  const { h, id, runDir } = await stoppedOldRun(2);
  try {
    // The ledger says the first turn was written by a tool that no seat of this run has.
    const file = join(runDir, "build-turns.json");
    const ledger = JSON.parse(await readFile(file, "utf8")) as { entries: { provider: string; turn_index: number }[] };
    const first = ledger.entries.find((e) => e.turn_index === 0);
    assert.ok(first !== undefined);
    first.provider = "copilot-cli";
    await writeFile(file, JSON.stringify(ledger));
    assert.match((await say(h, id, "continue")).text, /saved seats do not give the models/);
    assert.deepEqual(await turns(h), PER_TOOL.slice(0, 1));
  } finally {
    await h.stop();
  }
});

test("the planner's model is gone when the spec is written: the message and `continue` agree, and no research topic is read again", { timeout: TEST_MS }, async () => {
  const planner = "claude-fable-5-2";
  const dir = await repo();
  const own = await ownConfig();
  const config = { ...own, roles: { ...(own["roles"] as Record<string, unknown>), planner: { provider: "claude-code", model: planner } } };
  let h: Harness = await startAgent({ ownConfig: config });
  try {
    const id = await h.open(dir);
    await say(h, id, "make me a word counter");
    h = await killAndReopen(h, id, dir, { ownConfig: config, noSuchModels: [planner] });
    const stopped = (await go(h, id)).text;
    const read = async (): Promise<string[]> => (await lines(h, "calls.txt")).filter((c) => c.startsWith("research:"));
    const before = await read();
    assert.ok(before.length > 0, "the research was paid for");
    assert.match(stopped, /The AI model this work was approved with is not available[\s\S]*carry the run on/);
    assert.match(stopped, /Reply `continue`/);
    assert.doesNotMatch(stopped, /cannot be carried on/);
    assert.match((await say(h, id, "continue")).text, /Reply `continue`/, "still gone: still the same run");
    h = await killAndReopen(h, id, dir, { ownConfig: config });
    await say(h, id, "continue");
    assert.match((await approve(h, id)).text, /## Finished/);
    assert.deepEqual(await read(), before, "no topic was read again");
  } finally {
    await h.stop();
  }
});


for (const [what, said, told, parts] of [
  ["the usage limit is reached", "You've hit your usage limit. Try again at 5pm.", /The usage limit of your account with (?:codex-cli|claude-code) is reached, so KStack stopped and starts no further AI call\. The provider says it lifts at 5pm\. Nothing is wrong with your project/],
  ["the usage limit is reached, in two parts,", "You've hit your usage limit. Try again at 5pm.", /The usage limit of your account with (?:codex-cli|claude-code) is reached, so KStack stopped and starts no further AI call\. The provider says it lifts at 5pm\. Nothing is wrong with your project/, true],
  ["the sign-in is missing", "Error: Not logged in. Please run /login", /The AI provider isn't signed in on this computer/],
] as const) {
  test(`${what} in a build turn: the chat's last message says so, and the run can be carried on`, { timeout: TEST_MS }, async () => {
    const dir = await repo();
    let h: Harness = await startAgent({ turnsFail: said, parts: parts === true });
    try {
      const id = await atGate(h, dir);
      const { text } = await approve(h, id);
      assert.match(text, /## Stopped before the end/);
      assert.match(text, told);
      assert.match(text, /codex-cli|claude-code/, "which of the tools it was");
      assert.match(text, /limit/.test(said) ? /When the limit has lifted \(the provider says at 5pm\), reply `continue` to carry this run on from where it stopped/ : /Reply `continue` to carry this build on/);
      h = await killAndReopen(h, id, dir, { parts: parts === true });
      assert.match((await say(h, id, "continue")).text, /## Finished/, "and it is finished once the tool answers again");
    } finally {
      await h.stop();
    }
  });
}

for (const [what, said, told] of [
  ["the usage limit is reached", "You've hit your usage limit. Try again at 5pm.", /The usage limit of your account with \S+ is reached[^\n]*lifts at 5pm/],
  ["the sign-in is missing", "Error: Not logged in. Please run /login", /The AI provider isn't signed in on this computer/],
] as const) {
  test(`${what} when the spec is written: the run is carried on afterwards, and no research topic is read again`, { timeout: TEST_MS }, async () => {
    const dir = await repo();
    let h: Harness = await startAgent({ specFails: said });
    try {
      const id = await h.open(dir);
      await say(h, id, "make me a word counter");
      const stopped = (await go(h, id)).text;
      assert.match(stopped, told);
      assert.match(stopped, /[Rr]eply `continue`/);
      const read = async (): Promise<string[]> => (await lines(h, "calls.txt")).filter((c) => c.startsWith("research:"));
      const before = await read();
      assert.ok(before.length > 0, "the research was paid for");
      h = await killAndReopen(h, id, dir);
      await say(h, id, "continue");
      assert.match((await approve(h, id)).text, /## Finished/);
      assert.deepEqual(await read(), before, "no topic was read again");
    } finally {
      await h.stop();
    }
  });
}
