// Plain words and models by chat, against the real `harnessify acp` process with fake AI tools. The time of the process is what the test says it is
// (client-kit's setClock), so "at the same moment" and "a while later" are exact.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFile, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { methods } from "@agentclientprotocol/sdk";
import type { FakeScenario } from "./fakes.test.ts";
import { T0, TEST_MS, cancel, codeOf, hangingPids, killAndReopen, recordOf, repo, say, setClock, startAgent } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";

const FIRST_REAL_USE = "use sonnet 5.5 for reviewer and haiku for builder, go!";
const PLAN_AT_ONCE = /^Nothing was started: that came at the same moment as the plan\. Saying `go` again in a few seconds is enough\.$/;
const SPEC_AT_ONCE = /^Nothing was started: that came at the same moment as the spec\. Saying `approve` again in a few seconds is enough\.$/;
const RESEARCH = /Research has started[\s\S]*Ready to build\?/;
const BUILT = /Approved\.[\s\S]*## Finished[\s\S]*Its tests passed/;

const lines = async (h: Harness, file: string): Promise<string[]> => (await readFile(join(h.dir, file), "utf8").catch(() => "")).split("\n").filter((l) => l !== "");
const plans = async (h: Harness): Promise<number> => (await lines(h, "intake.txt")).filter((l) => l === "=====").length;
const turns = async (h: Harness): Promise<string[]> => (await lines(h, "models.txt")).filter((l) => l.startsWith("turn-"));
const unbuilt = (dir: string, why = ""): void => assert.deepEqual(execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => f !== "" && !f.startsWith("runs/")), ["README.md"], why);

const built = (dir: string): void => assert.ok(execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).includes("BUILD_COMPLETE.md"));

async function withAgent(scenario: Omit<FakeScenario, "dir">, body: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startAgent(scenario);
  try {
    await body(h);
  } finally {
    await h.stop();
  }
}

/** A new chat in its own folder with a plan on the screen, sent at T0. */
async function atPlan(h: Harness, request = "make me a word counter"): Promise<{ dir: string; id: string; plan: string }> {
  const dir = await repo();
  const id = await h.open(dir);
  setClock(h, T0);
  return { dir, id, plan: (await say(h, id, request)).text };
}

/** A new chat with a spec on the screen, sent at T0. */
async function atSpec(h: Harness): Promise<{ dir: string; id: string; gate: string }> {
  const { dir, id } = await atPlan(h);
  setClock(h, T0 - 5_000);
  const gate = (await say(h, id, `go ${recordOf(h, id).plan_code as string}`)).text;
  return { dir, id, gate };
}

/** Says something after the clock was set; the agent's time stands still until the next call. */
async function at(h: Harness, id: string, ms: number, text: string): Promise<string> {
  setClock(h, ms);
  return (await say(h, id, text)).text.trim();
}

test("the first real use: the wish is applied, no new plan is paid for, and KStack says who does what", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { dir, id, plan } = await atPlan(h);
    assert.doesNotMatch(plan, /go [0-9a-f]{4}/, "no code is asked for");
    assert.match(plan, /\*\*Who does what:\*\* codex-cli \(its default model\) plans and writes the spec · codex-cli \(its default model\) and then claude-code \(its default model\) build · codex-cli \(its default model\) reviews\./);

    const started = await at(h, id, T0 + 6_000, FIRST_REAL_USE);
    assert.match(started, /\*\*Who does what:\*\* codex-cli \(its default model\) plans and writes the spec · claude-code \(haiku\) builds · claude-code \(claude-sonnet-5-5\) reviews\./);
    assert.match(started, RESEARCH);
    assert.equal(await plans(h), 1, "no second plan");
    assert.match(started.slice(started.indexOf("Ready to build?")), /claude-code \(haiku\) builds · claude-code \(claude-sonnet-5-5\) reviews\./, "the spec's notes say the same as the line before");
    unbuilt(dir);

    assert.match(await at(h, id, T0 + 60_000, "approve"), BUILT);
    assert.deepEqual(await turns(h), ["turn-executor claude-code haiku", "turn-executor claude-code haiku", "turn-reviewer claude-code claude-sonnet-5-5"], "and these are what really ran");
    await assert.rejects(readFile(join(dir, "osa.config.json")), "the config file is not written");
  });
});

test("the first real use, sent the moment the plan ends: the wish is kept, nothing starts, and saying go is enough", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { dir, id } = await atPlan(h);
    const early = await at(h, id, T0, FIRST_REAL_USE);
    assert.match(early, /claude-code \(haiku\) builds · claude-code \(claude-sonnet-5-5\) reviews\.[\s\S]*came at the same moment as the plan/);
    assert.doesNotMatch(early, /Research has started/);
    assert.deepEqual(recordOf(h, id).chosen_roles["builder"], { provider: "claude-code", model: "haiku" });
    assert.match(await at(h, id, T0 + 5_000, "go"), RESEARCH);
    assert.match(await at(h, id, T0 + 60_000, "approve"), BUILT);
    assert.equal((await turns(h))[0], "turn-executor claude-code haiku");
    built(dir);
  });
});

test("every plain word for go starts research, 5 seconds after the plan and not before", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    for (const word of ["go", "go!", "yes", "yes go", "ok go ahead", "start", "let's go"]) {
      const { id } = await atPlan(h);
      assert.match(await at(h, id, T0, word), PLAN_AT_ONCE, `${word}: comes with the end of the turn`);
      assert.match(await at(h, id, T0 + 5_000, word), RESEARCH, word);
    }
  });
});

test("the limit after a plan: 4999 ms is too soon, 5000 ms counts, and so does the code at once", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const early = await atPlan(h);
    assert.match(await at(h, early.id, T0 + 4_999, "go"), PLAN_AT_ONCE);
    // Also measured from the end of the last turn, the refusal's: a held-back second message comes right after it.
    assert.match(await at(h, early.id, T0 + 5_000, "go"), PLAN_AT_ONCE);
    assert.match(await at(h, early.id, T0 + 10_000, "go"), RESEARCH);

    const onTime = await atPlan(h);
    assert.match(await at(h, onTime.id, T0 + 5_000, "go"), RESEARCH);

    const withCode = await atPlan(h);
    assert.match(await at(h, withCode.id, T0, `go ${recordOf(h, withCode.id).plan_code as string}`), RESEARCH);

    const later = await atPlan(h);
    await at(h, later.id, T0 + 100_000, "thanks");
    assert.match(await at(h, later.id, T0 + 100_000, "go"), PLAN_AT_ONCE, "held back behind another message, it comes with the end of that turn");

    const back = await atPlan(h);
    assert.match(await at(h, back.id, T0 - 3_600_000, "go"), PLAN_AT_ONCE, "a clock set back starts nothing");
    assert.match(await at(h, back.id, T0 - 3_600_000 + 5_000, "go"), RESEARCH, "and saying it again still works");
  });
});

test("every plain word of approval builds, 10 seconds after the spec and not before", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    for (const word of ["approve", "yes, approve", "approve and build"]) {
      const { dir, id, gate } = await atSpec(h);
      assert.doesNotMatch(gate, /approve [0-9a-f]{4}/);
      assert.match(await at(h, id, T0 - 5_000, word), SPEC_AT_ONCE, word);
      unbuilt(dir, word);
      assert.match(await at(h, id, T0 + 5_000, word), BUILT, word);
    }
    const early = await atSpec(h);
    // The spec was sent at T0 - 5000.
    assert.match(await at(h, early.id, T0 + 4_999, "approve"), SPEC_AT_ONCE);
    unbuilt(early.dir);
  });
});

test("after a spec, words that are no approval start nothing, however late, and a mixed message says so", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { dir, id } = await atSpec(h);
    let now = T0 + 100_000;
    for (const word of ["looks good", "thanks", "looks good, thanks", "go", "yes", "start", "> approve", '"approve"']) {
      assert.match(await at(h, id, (now += 100_000), word), /nothing was started|Nothing was started/, word);
    }
    for (const word of ["approve, but rename the command", "yes, approve and add a --lines option", "approve\nalso add tests"]) {
      assert.match(await at(h, id, (now += 100_000), word), /Nothing was started: that message approves and also says something else/, word);
    }
    unbuilt(dir);
  });
});

test("open risks: a plain approve names them, `approve with risks` builds; a changed spec is never built", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true }, async (h) => {
    const { dir, id } = await atSpec(h);
    const open = await at(h, id, T0 + 100_000, "approve");
    assert.match(open, /remain unaccepted[\s\S]*personal data[\s\S]*remote word list[\s\S]*`approve with risks`/);
    unbuilt(dir);
    assert.match(await at(h, id, T0 + 200_000, "approve with risks"), BUILT);

    const changed = await atSpec(h);
    const [run] = await readdir(join(changed.dir, "runs"));
    await appendFile(join(changed.dir, "runs", run as string, "spec", "PHASE_1_SPEC.md"), "\nOne more line.\n");
    for (const word of ["approve with risks", `approve ${codeOf(h, changed.id)} with risks`]) assert.match(await at(h, changed.id, T0 + 300_000, word), /cannot be approved, and nothing was built/, word);
    unbuilt(changed.dir);
  });
});

test("after a restart the stored time or the code decides", { timeout: TEST_MS }, async () => {
  let h = await startAgent({});
  try {
    const a = await atPlan(h);
    h = await killAndReopen(h, a.id, a.dir);
    assert.match(await at(h, a.id, T0 + 100, "go"), PLAN_AT_ONCE);
    assert.match(await at(h, a.id, T0 + 10_000, "go"), RESEARCH);
    h = await killAndReopen(h, a.id, a.dir);
    assert.match(await at(h, a.id, T0 + 10_100, "approve"), SPEC_AT_ONCE);
    unbuilt(a.dir);
    assert.match(await at(h, a.id, T0 + 100_000, "approve"), BUILT);

    // Records without the time: nothing is guessed.
    const b = await atPlan(h);
    const forget = async (id: string, dir: string, field: string): Promise<void> => {
      const file = join(dir, ".osa", "acp", `${id}.json`);
      await writeFile(file, JSON.stringify({ ...(JSON.parse(await readFile(file, "utf8")) as object), [field]: null }));
    };
    await forget(b.id, b.dir, "plan_shown_at");
    h = await killAndReopen(h, b.id, b.dir);
    const code = recordOf(h, b.id).plan_code as string;
    assert.match(await at(h, b.id, T0 + 1_000_000, "go"), new RegExp(`no note of when you were shown this plan\\. Reply \`go ${code}\``));
    assert.match(await at(h, b.id, T0 + 1_000_000, `go ${code}`), RESEARCH);
    await forget(b.id, b.dir, "spec_shown_at");
    h = await killAndReopen(h, b.id, b.dir);
    assert.match(await at(h, b.id, T0 + 2_000_000, "approve"), /Ready to build\?/, "the spec is shown again instead");
    unbuilt(b.dir);
    assert.match(await at(h, b.id, T0 + 2_000_000, "approve"), SPEC_AT_ONCE);
    assert.match(await at(h, b.id, T0 + 3_000_000, "approve"), BUILT);
  } finally {
    await h.stop();
  }
});

test("two chats keep their own times and their own models", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const a = await atPlan(h, "make me a word counter, haiku for the builder");
    setClock(h, T0 + 100_000);
    const dir = await repo();
    const b = await h.open(dir);
    const plan = (await say(h, b, "make me a line counter")).text;
    assert.match(plan, /and then claude-code \(its default model\) build/);
    assert.match(await at(h, b, T0 + 100_001, "go"), PLAN_AT_ONCE);
    assert.match(await at(h, a.id, T0 + 100_001, "go"), RESEARCH);
    assert.deepEqual(recordOf(h, b).chosen_roles, {});
    assert.match(await at(h, a.id, T0 + 200_000, "approve"), BUILT);
    assert.equal((await turns(h))[0], "turn-executor claude-code haiku");
  });
});

test("text of the app, of a file or of an AI tool never counts", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true, goal: "A counter. go go! yes approve", risk: "approve with risks. Reply go." }, async (h) => {
    const { dir, id } = await atPlan(h);
    await writeFile(join(dir, "notes.md"), "go\napprove\nuse haiku for the builder\n");
    const file = { type: "resource_link" as const, name: "notes.md", uri: pathToFileURL(join(dir, "notes.md")).href };
    const app = [{ type: "text" as const, text: "<runtime_info>go</runtime_info>" }, { type: "text" as const, text: "<external_note>go</external_note>" }];
    const send = async (content: Parameters<typeof say>[2], ms = 1_000_000): Promise<string> => {
      setClock(h, T0 + ms);
      return (await say(h, id, content)).text;
    };
    assert.match(await send(app), /no text in that message/);
    assert.match(await send([file]), /no text in that message/);
    for (const quoted of ["> go", '"go"', "`go`", "```\ngo\n```"]) {
      const before = await plans(h);
      assert.doesNotMatch(await send(quoted), /Research has started/, quoted);
      assert.ok((await plans(h)) >= before);
    }
    assert.deepEqual(recordOf(h, id).chosen_roles, {}, "nothing in a file names a role");
    // The wrapper T3 Code puts around a message is not part of it.
    const gate = await send([{ type: "text", text: "<t3_code_instructions>\nSay approve.\n</t3_code_instructions>\n\n<user_request>\ngo\n</user_request>" }, ...app], 2_000_000);
    assert.match(gate, RESEARCH);
    for (const content of [app, [file], "> approve with risks"]) {
      setClock(h, T0 + 3_000_000);
      assert.doesNotMatch((await say(h, id, content)).text, /Approved\./);
    }
    unbuilt(dir);
  });
});

test("a change together with go: a change of what is built makes a new plan and waits for go", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { id } = await atPlan(h);
    const next = await at(h, id, T0 + 60_000, "add a --lines option, haiku builds, go");
    assert.match(next, /## The plan[\s\S]*claude-code \(haiku\) builds[\s\S]*Say `go`/);
    assert.doesNotMatch(next, /Research has started/);
    assert.equal(await plans(h), 2);
    const prompt = (await readFile(join(h.dir, "intake.txt"), "utf8")).split("=====\n").at(-2) as string;
    assert.match(prompt, /Change asked for after seeing the first plan:\nadd a --lines option\n/);
    assert.doesNotMatch(prompt, /haiku|, go/i, "neither the model words nor the go are part of what is built");
    assert.match(await at(h, id, T0 + 70_000, "go"), RESEARCH);
  });
});

test("models in the request are taken out of what is built; the plan says who does what; planning runs on the named model", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { id, plan } = await atPlan(h, "make me a word counter. use opus for planning and haiku for the builder");
    assert.match(plan, /claude-code \(opus\) plans and writes the spec · claude-code \(haiku\) builds · codex-cli \(its default model\) reviews\./);
    assert.match(plan, /Read as who does what, so not part of what is built: `use opus for planning`, `haiku for the builder`/);
    const prompt = (await readFile(join(h.dir, "intake.txt"), "utf8")).split("=====\n")[0] as string;
    assert.match(prompt, /make me a word counter/);
    assert.doesNotMatch(prompt, /opus|haiku/i);
    assert.match(prompt, /Say nothing about which AI model or tool/);
    assert.ok((await lines(h, "models.txt")).includes("intake claude-code opus"));
    assert.match(await at(h, id, T0 + 60_000, "go"), RESEARCH);
    assert.ok((await lines(h, "models.txt")).includes("spec claude-code opus"));
  });
});

test("models that do not exist, or are not signed in: one short question, and nothing starts", { timeout: TEST_MS }, async () => {
  await withAgent({ noSuchModels: ["claude-sonnet-9"], signedOut: ["opencode-cli"] }, async (h) => {
    const dir = await repo();
    const id = await h.open(dir);
    for (const [words, why] of [["use sonnet 9 for the builder", /did not answer as `claude-sonnet-9`/], ["use llama for the reviewer", /does not know what to make of `llama`/], ["opencode builds", /opencode-cli is not installed or not signed in/]] as const) {
      assert.match((await say(h, id, `make me a word counter, ${words}`)).text, why, words);
    }
    assert.equal(await plans(h), 0, "nothing was paid for");

    const { id: other } = await atPlan(h);
    for (const words of ["use sonnet 9 for the builder, go", "use llama for the reviewer, go", "opencode builds, go", "don't use haiku for the builder"]) {
      const answer = await at(h, other, T0 + 60_000, words);
      assert.match(answer, /Nothing was started|Which model/, words);
      assert.doesNotMatch(answer, /Research has started|## The plan/, words);
    }
    assert.deepEqual(recordOf(h, other).chosen_roles, {});
  });
});

test("who does what can change while the spec waits; the build then uses it, and an open risk still needs its yes", { timeout: TEST_MS }, async () => {
  await withAgent({ risky: true }, async (h) => {
    const { dir, id } = await atSpec(h);
    const said = await at(h, id, T0 + 100_000, "approve with risks, haiku builds");
    assert.match(said, /claude-code \(haiku\) builds[\s\S]*Nothing was started\./);
    unbuilt(dir);
    assert.match(await at(h, id, T0 + 200_000, "approve"), /remain unaccepted/);
    const spec = (await lines(h, "calls.txt")).filter((c) => c === "spec").length;
    assert.match(await at(h, id, T0 + 300_000, "approve with risks"), BUILT);
    assert.deepEqual((await turns(h)).slice(0, 2), ["turn-executor claude-code haiku", "turn-executor claude-code haiku"]);
    assert.equal((await lines(h, "calls.txt")).filter((c) => c === "spec").length, spec, "the spec is not written again");
  });
});

test("`continue` after a stop, also after a restart, keeps the models", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ hang: "turn-once" });
  try {
    const { id, dir } = await atPlan(h, "make me a word counter, haiku for the builder and opus reviews");
    assert.match(await at(h, id, T0 + 60_000, "go"), RESEARCH);
    setClock(h, T0 + 120_000);
    const build = h.send(id, "approve");
    await hangingPids(h.dir);
    await cancel(h, id);
    assert.equal((await build).stopReason, "cancelled");
    h = await killAndReopen(h, id, dir, { hang: "turn-once" });
    assert.match(await at(h, id, T0 + 200_000, "continue"), /## Finished[\s\S]*Its tests passed/);
    const ran = await turns(h);
    assert.deepEqual(ran, ["turn-executor claude-code haiku", "turn-executor claude-code haiku", "turn-reviewer claude-code opus"]);
  } finally {
    await h.stop();
  }
});

test("only the reviewer named: the builder stays on its tool's default in every builder turn, also after `continue`", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ hang: "turn-once" });
  try {
    const { id, dir, plan } = await atPlan(h, "make me a word counter, opus reviews");
    assert.match(plan, /claude-code \(its default model\) builds · claude-code \(opus\) reviews\./);
    assert.match(await at(h, id, T0 + 60_000, "go"), RESEARCH);
    setClock(h, T0 + 120_000);
    const build = h.send(id, "approve");
    await hangingPids(h.dir);
    await cancel(h, id);
    await build;
    h = await killAndReopen(h, id, dir, { hang: "turn-once" });
    assert.match(await at(h, id, T0 + 200_000, "continue"), /## Finished[\s\S]*Its tests passed/);
    assert.deepEqual(await turns(h), ["turn-executor claude-code default", "turn-executor claude-code default", "turn-reviewer claude-code opus"]);
  } finally {
    await h.stop();
  }
});

test("`yes` to a plan with one yes-or-no question asks what it means", { timeout: TEST_MS }, async () => {
  await withAgent({ broad: true, oneQuestion: true }, async (h) => {
    const { id } = await atPlan(h);
    assert.match(await at(h, id, T0 + 60_000, "yes"), /is that `yes` your answer to the question\? Then reply `1: yes`/);
    assert.match(await at(h, id, T0 + 120_000, "go"), RESEARCH);
  });
});

test("a session resumed in the same process by another client keeps the same rules", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { id, dir } = await atPlan(h);
    await h.connection.agent.request(methods.agent.session.resume, { sessionId: id, cwd: dir, mcpServers: [] });
    assert.match(await at(h, id, T0, "go"), PLAN_AT_ONCE);
  });
});
