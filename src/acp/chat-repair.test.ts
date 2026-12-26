// The faults the review of plain words and models by chat found, and T3 Code's mark on a message nobody typed, against the real `harnessify acp` process
// with fake AI tools. The time is what the test says it is.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { FakeScenario } from "./fakes.test.ts";
import { T0, TEST_MS, cancel, hangingPids, recordOf, repo, say, setClock, startAgent } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";

const lines = async (h: Harness, file: string): Promise<string[]> => (await readFile(join(h.dir, file), "utf8").catch(() => "")).split("\n").filter((l) => l !== "");
/** Every call to a model so far, as `purpose provider model`, without the tiny trial calls. */
const calls = async (h: Harness): Promise<string[]> => (await lines(h, "models.txt")).filter((l) => !l.startsWith("provider-probe "));
const lastPrompt = async (h: Harness): Promise<string> => (await readFile(join(h.dir, "intake.txt"), "utf8")).split("=====\n").at(-2) as string;
const unbuilt = (dir: string, why = ""): void => assert.deepEqual(execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8" }).split("\n").filter((f) => f !== "" && !f.startsWith("runs/")), ["README.md"], why);
const whoIn = (text: string): string => [...text.matchAll(/^\*\*Who does what[^\n]*$/gm)].map((m) => m[0]).join("\n");

async function withAgent(scenario: Omit<FakeScenario, "dir">, body: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startAgent(scenario);
  try {
    await body(h);
  } finally {
    await h.stop();
  }
}

/** A config of the person's own, in which KStack picks the two AI tools itself unless `providers` names them. */
function ownConfig(providers: Record<string, unknown>): Omit<FakeScenario, "dir"> {
  const suite = join(mkdtempSync(join(tmpdir(), "kstack-acp-own-")), "suite.cjs");
  writeFileSync(suite, "process.exit(0);\n");
  return {
    signedOut: ["antigravity-cli", "opencode-cli", "copilot-cli"],
    ownConfig: { providers, agents: { application: false }, premortem: { mode: "off" }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: [process.execPath, suite] } },
  };
}

/** Says something a while after whatever came before. */
function talker(h: Harness): (id: string, text: string, later?: number) => Promise<string> {
  let now = T0;
  return async (id, text, later = 60_000) => {
    setClock(h, (now += later));
    return (await say(h, id, text)).text.trim();
  };
}

async function chat(h: Harness): Promise<{ dir: string; id: string; tell: (text: string, later?: number) => Promise<string> }> {
  const dir = await repo();
  const id = await h.open(dir);
  const tell = talker(h);
  return { dir, id, tell: (text, later) => tell(id, text, later) };
}

test("a planner and a researcher named while the spec waits: what is done is said, and the planner is used for what is left", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { tell } = await chat(h);
    await tell("make me a word counter");
    const gate = await tell("go");
    assert.match(whoIn(gate.slice(gate.indexOf("Ready to build?"))), /Who does what from here:/);
    const said = await tell("opus for planning, haiku researches");
    assert.doesNotMatch(said, /claude-code \(haiku\) researches/);
    assert.doesNotMatch(said, /claude-code \(opus\) plans/);
    assert.match(whoIn(said), /claude-code \(opus\) writes the build's summaries/);
    assert.match(said, /The plan, the research and the spec are already done, so naming a researcher has no effect on this run\./);
    assert.match(said, /starting with `new:`/);
    const before = (await calls(h)).length;
    assert.match(await tell("approve"), /FINISHED OK/);
    const after = (await calls(h)).slice(before).filter((l) => !l.startsWith("turn-"));
    assert.ok(after.length > 0, "the build asks the planner for its summaries");
    for (const l of after) assert.match(l, / claude-code opus$/, "every planner call of the build is the named one's");
  });
});

test("the way to have finished jobs done again, as KStack says it, works", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { tell } = await chat(h);
    await tell("make me a word counter");
    await tell("go");
    assert.match(await tell("sonnet checks the research"), /a cross-checker has no effect on this run\./);
    const before = (await calls(h)).length;
    await tell("new: make me a word counter, sonnet checks the research");
    await tell("go");
    assert.ok((await calls(h)).slice(before).includes("research-crosscheck claude-code sonnet"), "the named cross-checker is really used");
  });
});

test("a cross-checker and a researcher named before go are listed and used", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { tell } = await chat(h);
    const plan = await tell("make me a word counter. haiku researches, sonnet checks the research");
    assert.match(whoIn(plan), /claude-code \(haiku\) researches · claude-code \(sonnet\) checks the research\./);
    await tell("go");
    const made = await calls(h);
    assert.ok(made.some((l) => /^research\S* claude-code haiku$/.test(l)), made.join("\n"));
    assert.ok(made.includes("research-crosscheck claude-code sonnet"), made.join("\n"));
  });
});

test("KStack picks the tools itself: a builder and reviewer named while the spec waits are the ones that build", { timeout: TEST_MS }, async () => {
  await withAgent(ownConfig({}), async (h) => {
    const { tell } = await chat(h);
    await tell("make me a word counter");
    await tell("go");
    const said = await tell("haiku builds, sonnet reviews");
    assert.match(whoIn(said), /claude-code \(haiku\) builds · claude-code \(sonnet\) reviews\./);
    assert.match(await tell("approve"), /FINISHED OK/);
    assert.deepEqual((await calls(h)).filter((l) => l.startsWith("turn-")), ["turn-executor claude-code haiku", "turn-executor claude-code haiku", "turn-reviewer claude-code sonnet"]);
  });
});

test("only a tool named, and the config names its model: KStack says that model, which is the one that runs", { timeout: TEST_MS }, async () => {
  await withAgent(ownConfig({ pair: ["codex-cli", "claude-code"], modelOverrides: { "claude-code": "opus" } }), async (h) => {
    const { tell } = await chat(h);
    await tell("make me a word counter");
    const started = await tell("claude reviews, claude builds, go");
    assert.doesNotMatch(started, /claude-code \(its default model\)/);
    assert.match(whoIn(started), /claude-code \(opus\) builds · claude-code \(opus\) reviews\./);
    assert.match(await tell("approve"), /FINISHED OK/);
    for (const l of (await calls(h)).filter((c) => c.startsWith("turn-"))) assert.match(l, /claude-code opus$/);
  });
});

test("ordinary sentences with a job word stay in the request", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    for (const request of [
      "Users can post reviews; the reviewer is anonymous.",
      "A form tool where the builder is drag-and-drop",
      "Compare outputs, review with gemini, export CSV",
    ]) {
      const { id, tell } = await chat(h);
      const plan = await tell(request);
      assert.match(plan, /^[\s\S]*## The plan/, request);
      assert.ok((await lastPrompt(h)).includes(request), `the planner is given all of it: ${request}`);
      assert.deepEqual(recordOf(h, id).chosen_roles, {}, request);
      if (request.includes("gemini")) assert.match(plan, /You may have meant to name a model in `review with gemini`\. KStack changed nothing for it/);
    }
    const { tell } = await chat(h);
    await tell("make me a word counter");
    assert.match(await tell("correct 1: the planner is optional"), /## The plan/);
  });
});

test("an answer that names a model stays the whole answer", { timeout: TEST_MS }, async () => {
  await withAgent({ broad: true, oneQuestion: true }, async (h) => {
    const { id, tell } = await chat(h);
    await tell("make me a word counter");
    const plan = await tell("1: use haiku for the review");
    assert.match(await lastPrompt(h), /use haiku for the review/);
    assert.deepEqual(recordOf(h, id).chosen_roles, {});
    assert.match(plan, /You may have meant to name a model in `1: use haiku for the review`/);
  });
});

test("one model for two jobs in one breath sets both", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    for (const request of ["make me a word counter. use opus for planning and review", "make me a word counter. opus plans and reviews"]) {
      const { id, tell } = await chat(h);
      await tell(request);
      const opus = { provider: "claude-code", model: "opus" };
      assert.deepEqual(recordOf(h, id).chosen_roles, { planner: opus, reviewer: opus }, request);
      assert.doesNotMatch(await lastPrompt(h), /use opus|opus plans/i, request);
    }
  });
});

test("`yes please` to a plan with one yes-or-no question is asked about, as `yes` is", { timeout: TEST_MS }, async () => {
  await withAgent({ broad: true, oneQuestion: true }, async (h) => {
    const { tell } = await chat(h);
    await tell("make me a word counter");
    for (const word of ["yes", "yes please", "yes, thank you", "ok yes thanks"]) assert.match(await tell(word), /^Nothing was started: is that `yes` your answer/, word);
  });
});

test("a run that `reject` leaves because its files cannot be read takes its models with it", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    const { dir, id, tell } = await chat(h);
    await tell("make me a word counter. haiku builds");
    await tell("go");
    const runId = recordOf(h, id).run_id as string;
    for (const d of [join(dir, "runs", runId), join(dir, ".osa", "runs", runId)]) {
      for (const f of await readdir(d)) if (f !== "chosen-roles.json" && f !== "owner") await rm(join(d, f), { recursive: true, force: true });
    }
    assert.match(await tell("reject"), /this chat has left it/);
    assert.deepEqual(recordOf(h, id).chosen_roles, {});
    assert.doesNotMatch(whoIn(await tell("make me a line counter")), /haiku/);
  });
});

const MARKS = [
  "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]",
  "[T3 Code: the agent in T3 thread 0f1e2d3c sent this message, not the user.]",
  "[T3 Code: scheduled task \"nightly\" sent this prompt, not the user typing in this chat.]",
];
const NOT_TYPED = /^Nothing was started: that was not typed by you in this chat \(T3 Code marked it as sent for someone else\)\. Please type it yourself\.$/;

test("a message T3 Code marks as not typed never says go, approve or continue, however late; a request from it is planned", { timeout: TEST_MS }, async () => {
  await withAgent({}, async (h) => {
    for (const mark of MARKS) {
      const { dir, id, tell } = await chat(h);
      const sent = (text: string): Promise<string> => tell(`${mark}\n\n${text}`, 3_600_000);
      assert.match(await sent("make me a word counter"), /## The plan/);
      assert.doesNotMatch(await lastPrompt(h), /T3 Code/);
      const made = (await calls(h)).length;
      for (const word of ["go", "yes please", "ok go ahead", `go ${recordOf(h, id).plan_code as string}`, "haiku builds, go", "approve", "continue"]) assert.match(await sent(word), NOT_TYPED, `${mark} ${word}`);
      assert.equal((await calls(h)).length, made, "nothing was asked of any model");
      assert.deepEqual(recordOf(h, id).chosen_roles, {});
      await tell("go");
      const code = recordOf(h, id).shown_spec_sha256?.slice(0, 4) as string;
      for (const word of ["approve", "yes, approve", "approve and build", `approve ${code}`, "approve with risks", "go", "continue", "looks good, approve it"]) assert.match(await sent(word), NOT_TYPED, `${mark} ${word}`);
      unbuilt(dir, mark);
      // Still waiting, and the person's own word builds. The mark inside T3 Code's wrapping of a first message counts as well.
      const wrapped = `<t3code_instructions>\nx\n</t3code_instructions>\n<user_request>\n${mark}\n\napprove\n</user_request>`;
      assert.match(await tell(wrapped), NOT_TYPED);
      assert.match(await tell("approve"), /FINISHED OK/);
    }
  });
});

test("`continue` of a stopped run from a marked message is refused, and nothing runs", { timeout: TEST_MS }, async () => {
  await withAgent({ hang: "turn-once" }, async (h) => {
    const { id, tell } = await chat(h);
    await tell("make me a word counter");
    await tell("go");
    const building = tell("approve");
    await hangingPids(h.dir);
    await cancel(h, id);
    await building;
    const before = (await calls(h)).length;
    for (const mark of MARKS) for (const word of ["continue", "continue with risks"]) assert.match(await tell(`${mark}\n\n${word}`, 3_600_000), NOT_TYPED, `${mark} ${word}`);
    assert.equal((await calls(h)).length, before);
    assert.match(await tell("continue"), /FINISHED OK/);
  });
});
