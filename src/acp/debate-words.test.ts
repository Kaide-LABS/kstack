// The debate before the spec, by chat: the plan says how big the task is and whether the AIs will debate it, and plain words change that before it is paid
// for. The chat tests run the real `harnessify acp` process with fake AI tools.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { T0, TEST_MS, cancel, hangingPids, killAndReopen, repo, say, setClock, startAgent } from "./client-kit.test.ts";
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
    ["don't debate", "off", false], ["Do not debate it.", "off", false], ["no debate, thanks", "off", false], ["no debate this time", "off", false], ["don't debate it, go", "off", true],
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

const ONE = { grade: LARGE, providers: { pair: ["claude-code", "claude-code"] } };
/** The AIs that debated, as `provider model`. */
const debaters = async (h: Harness): Promise<string[]> => [...new Set((await readFile(join(h.dir, "models.txt"), "utf8")).split("\n").filter((l) => l.startsWith("spec-debate:")).map((l) => l.replace(/^\S+ /, "")))].sort();

test("one provider: the plan names its two models; after other models were named for the work the line is said again with the AIs that will debate", { timeout: TEST_MS }, async () => {
  const h = await startAgent(ONE);
  try {
    const id = await h.open(await repo());
    assert.match(await at(h, id, T0, "make me a word counter"), /: claude-code \(opus\) and claude-code \(sonnet\)\. The debate costs more: usually 6 more AI calls/);
    assert.match(await at(h, id, T0 + 5_000, "haiku builds"), /: claude-code \(opus\) and claude-code \(haiku\)\. The debate costs more/);
    assert.doesNotMatch(await at(h, id, T0 + 10_000, "haiku builds"), /Task size/, "nothing new to say");
    await at(h, id, T0 + 40_000, "go");
    assert.deepEqual(await debaters(h), ["claude-code haiku", "claude-code opus"]);
  } finally {
    await h.stop();
  }
});

test("one model only: one plain sentence, no word that cannot help, and one AI writes the spec", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ grade: LARGE, providers: { pair: ["codex-cli", "codex-cli"] } });
  try {
    const id = await h.open(await repo());
    const plan = await at(h, id, T0, "make me a word counter");
    assert.match(plan, /One AI writes the spec, without a debate: a debate needs two different models, and KStack knows only one here, codex-cli \(its default model\)\.\n/);
    assert.match(await at(h, id, T0 + 20_000, "go"), /Ready to build\?/);
    assert.equal(await debated(h), false);
  } finally {
    await h.stop();
  }
});

test("a stop in the debate and `continue`: no plan of an AI is paid for twice", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ ...ONE, hang: "spec-debate:attack" });
  try {
    const dir = await repo();
    const id = await h.open(dir);
    await at(h, id, T0, "make me a word counter");
    setClock(h, T0 + 20_000);
    const reply = say(h, id, "go");
    const pids = await hangingPids(h.dir);
    await cancel(h, id);
    assert.match((await reply).text, /Reply `continue` to carry this run on/);
    h = await killAndReopen(h, id, dir, ONE, pids);
    assert.match(await at(h, id, T0 + 60_000, "continue"), /The AIs debated the plan[\s\S]*Ready to build\?|Ready to build\?[\s\S]*The AIs debated the plan/);
    assert.equal((await calls(h)).filter((c) => c === "spec-debate:brainstorm").length, 2);
  } finally {
    await h.stop();
  }
});

const debateCalls = async (h: Harness): Promise<string[]> => (await calls(h)).filter((c) => c.startsWith("spec-debate:"));

test("a kill in the debate and `continue`, with a real model's research check, which is worded differently every time: no finished call is paid for twice", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ ...ONE, checkVaries: true, hang: "spec-debate:attack" });
  try {
    const dir = await repo();
    const id = await h.open(dir);
    await at(h, id, T0, "make me a word counter");
    setClock(h, T0 + 20_000);
    say(h, id, "go").catch(() => undefined);
    const pids = await hangingPids(h.dir);
    h = await killAndReopen(h, id, dir, { ...ONE, checkVaries: true }, pids);
    assert.match(await at(h, id, T0 + 60_000, "continue"), /The AIs debated the plan/);
    assert.equal((await calls(h)).filter((c) => c === "research-crosscheck").length, 2, "the check was made again, in other words");
    assert.equal((await debateCalls(h)).filter((c) => c === "spec-debate:brainstorm").length, 2);
  } finally {
    await h.stop();
  }
});

test("after a stop the debate can still be refused, and other models named for the work show who would debate", { timeout: TEST_MS }, async () => {
  let h = await startAgent({ ...ONE, hang: "spec-debate:attack" });
  try {
    const dir = await repo();
    const id = await h.open(dir);
    await at(h, id, T0, "make me a word counter");
    setClock(h, T0 + 20_000);
    const reply = say(h, id, "go");
    const pids = await hangingPids(h.dir);
    await cancel(h, id);
    assert.match((await reply).text, /without the debate of the AIs, reply `continue without debate`/);
    h = await killAndReopen(h, id, dir, ONE, pids);
    const before = (await debateCalls(h)).length;
    assert.match(await at(h, id, T0 + 60_000, "what now"), /2 AIs will debate the plan .* Say `no debate` to skip it\.[\s\S]*This chat has an unfinished run/);
    assert.match(await at(h, id, T0 + 65_000, "fable builds"), /claude-code \(opus\) and claude-code \(fable\)\. The debate costs more/);
    assert.match(await at(h, id, T0 + 70_000, "no debate"), /you turned that off for this run\.[\s\S]*Nothing was started yet\. Say `continue`/);
    assert.match(await at(h, id, T0 + 75_000, "debate"), /will debate the plan[\s\S]*Nothing was started yet/);
    assert.match(await at(h, id, T0 + 80_000, "continue without debate"), /turned that off[\s\S]*Ready to build\?/);
    assert.equal((await debateCalls(h)).length, before, "no further call of the debate");
  } finally {
    await h.stop();
  }
});

for (const noMemory of [false, true]) test(`\`rewrite\` after a debate: the spec is really written again, and the chat says what it can cost${noMemory ? "; without a project memory the debate is kept" : ""}`, { timeout: TEST_MS }, async () => {
  const h = await startAgent({ ...ONE, noMemory, risky: true, risk: "password=all-customer-data-is-deleted", riskLater: "Deletes customer data after 30 days." });
  try {
    const id = await h.open(await repo());
    await at(h, id, T0, "make me a word counter");
    const gate = await at(h, id, T0 + 20_000, "go");
    assert.match(gate, /This spec cannot be approved[\s\S]*about 12 calls: the debate again, the spec and its reviews, and two that check/);
    const before = (await calls(h)).filter((c) => c !== "").length;
    assert.match(await at(h, id, T0 + 60_000, "rewrite"), /Deletes customer data after 30 days\.[\s\S]*To build this, say/);
    const paid = (await calls(h)).filter((c) => c !== "").slice(before);
    assert.ok(paid.includes("spec"), paid.join());
    assert.equal(paid.length, noMemory ? 6 : 12, paid.join());
  } finally {
    await h.stop();
  }
});

test("no config at all and one tool signed in: KStack picks the provider and both models by itself, and the chat names the ones that debate", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ grade: LARGE, ownConfig: { agents: { application: false }, premortem: { mode: "off" } }, signedOut: ["codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"] });
  try {
    const id = await h.open(await repo());
    assert.match(await at(h, id, T0, "make me a word counter"), /: claude-code \(opus\) and claude-code \(sonnet\)\. The debate costs more: usually 6 more AI calls/);
    assert.match(await at(h, id, T0 + 20_000, "go"), /The AIs debated the plan/);
    assert.deepEqual(await debaters(h), ["claude-code opus", "claude-code sonnet"]);
  } finally {
    await h.stop();
  }
});
