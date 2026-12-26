// The debate before the spec, by chat: the plan says how big the task is and whether the AIs will debate it, and plain words change that before it is paid
// for. The chat tests run the real `harnessify acp` process with fake AI tools.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { T0, TEST_MS, repo, say, setClock, startAgent } from "./client-kit.test.ts";
import type { Harness } from "./client-kit.test.ts";
import { isReplyWord, parsePlanReply } from "./prompt.ts";
import { quoteSummary } from "./quote.ts";

const LARGE = { grade: "large", separateParts: 5, unknowns: 4, outsideServices: 1, code: "new", reason: "r" };
const calls = async (h: Harness): Promise<string[]> => (await readFile(join(h.dir, "calls.txt"), "utf8")).split("\n");
const debated = async (h: Harness): Promise<boolean> => (await calls(h)).includes("spec-debate:brainstorm");
const at = async (h: Harness, id: string, ms: number, text: string): Promise<string> => {
  setClock(h, ms);
  return (await say(h, id, text)).text;
};

test("the words: only a whole message switches the debate, alone or with the go-ahead", () => {
  for (const [text, choice, go] of [
    ["debate", "on", false], ["Debate it, please", "on", false], ["with debate", "on", false], ["hold the debate", "on", false], ["debate on", "on", false], ["go with debate", "on", true], ["yes, go with the debate", "on", true],
    ["no debate", "off", false], ["No debate.", "off", false], ["skip the debate", "off", false], ["debate off", "off", false], ["ok, no debate", "off", false], ["go without debate", "off", true], ["go, no debate", "off", true], ["no debate, go!", "off", true], ["turn the debate off", "off", false],
  ] as const) assert.deepEqual(parsePlanReply(text, []), { kind: "debate", choice, go }, text);
  for (const text of ["add a debate page", "no debate club members in the list", "debate timer", "the debate should be off the page"]) assert.equal(parsePlanReply(text, []).kind, "change", text);
  assert.equal(parsePlanReply("go", []).kind, "go");
  assert.equal(parsePlanReply("no", []).kind, "cancel");
  assert.equal(isReplyWord("no debate"), true, "never a request of its own");
});

test("the summary's line about the size is shown as KStack's own label", () => {
  assert.match(quoteSummary(["**Task size:** large (1 file). The AIs debated the plan before the spec was written."]), /\*\*Task size:\*\*/);
});

test("large: the plan says it before anything is paid for; `no debate` switches it off without a new plan, and `go` then writes the spec with one AI", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ grade: LARGE });
  try {
    const id = await h.open(await repo());
    const plan = await at(h, id, T0, "make me a word counter");
    assert.match(plan, /\*\*Task size:\*\* large .*2 AIs will debate the plan .*costs more.* Say `no debate` to skip it\./);
    const off = await at(h, id, T0 + 5_000, "no debate");
    assert.match(off, /will not debate the plan: you turned that off for this run[\s\S]*Nothing was started yet\.[\s\S]*Say `go`/);
    assert.deepEqual((await calls(h)).filter((c) => c !== ""), ["intake"], "no second plan");
    assert.match(await at(h, id, T0 + 20_000, "go"), /Ready to build\?/);
    assert.equal(await debated(h), false);
  } finally {
    await h.stop();
  }
});

test("large and `go`: the debate is held and the summary says so", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ grade: LARGE });
  try {
    const id = await h.open(await repo());
    await at(h, id, T0, "make me a word counter");
    assert.match(await at(h, id, T0 + 20_000, "go"), /\*\*Task size:\*\*.*The AIs debated the plan/);
    assert.equal(await debated(h), true);
  } finally {
    await h.stop();
  }
});

test("medium: no debate; the word given for one plan holds for the plan made again after a change, and `go with debate` starts with one", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ grade: { ...LARGE, grade: "medium" } });
  try {
    const id = await h.open(await repo());
    assert.match(await at(h, id, T0, "make me a word counter"), /medium .*only done for large tasks\. Say `debate` to have one\./);
    assert.match(await at(h, id, T0 + 5_000, "debate"), /will debate the plan/);
    assert.match(await at(h, id, T0 + 10_000, "count the lines too"), /medium .*2 AIs will debate the plan/);
    assert.match(await at(h, id, T0 + 15_000, "no debate"), /turned that off/);
    assert.match(await at(h, id, T0 + 40_000, "go with debate"), /will debate the plan[\s\S]*Ready to build\?/);
    assert.equal(await debated(h), true);
  } finally {
    await h.stop();
  }
});
