// What the message before the approval says about two builders at the same time, in the real `acp` process: only when they are switched on, and then whether
// this build can use them and what that can cost.

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { atGate, repo, startAgent } from "./client-kit.test.ts";
import type { FakeScenario } from "./fakes.test.ts";

const TEST_MS = 240_000;
const own = (more: object = {}): unknown => ({ build: { parallel: { enabled: true } }, providers: { pair: ["codex-cli", "claude-code"], ...more }, agents: { application: false }, premortem: { mode: "off" } });

async function gateText(scenario: Omit<FakeScenario, "dir">, noRecord = false): Promise<string> {
  const h = await startAgent(scenario);
  try {
    // The safety check was passed when the agent started; a person who never ran it has no such file.
    if (noRecord) await writeFile(join(h.dir, "parallel-gate.json"), "{}").then(() => undefined);
    await mkdir(join(h.dir, "parts"), { recursive: true });
    return h.seen(await atGate(h, await repo())).text();
  } finally {
    await h.stop();
  }
}

test("before the approval the person reads what two builders at the same time can cost, or why this build will not use them; switched off, nothing is said", { timeout: TEST_MS }, async () => {
  const [on, off, capped, unchecked] = await Promise.all([gateText({ parts: true }), gateText({}), gateText({ parts: true, ownConfig: own({ maxRunTokens: 1_000_000_000 }) }), gateText({ parts: true }, true)]);
  assert.match(on, /\*\*Two builders at the same time\*\* \(`build\.parallel`\) are switched on[^\n]*up to four times as many builder turns/);
  assert.doesNotMatch(off, /Two builders|build\.parallel/);
  assert.match(capped, /switched on, but this build will not use them, because a token limit is set\./);
  assert.match(unchecked, /switched on, but this build will not use them, because the parallel-parts gate record is not valid[^\n]*README says how to pass this check/);
});

test("a large task with two builders: before the approval each extra cost is said once, the debate's in calls already made; with neither, neither", { timeout: TEST_MS }, async () => {
  const LARGE = { grade: "large", separateParts: 5, unknowns: 4, outsideServices: 1, code: "new", reason: "r" };
  const [both, neither] = await Promise.all([gateText({ parts: true, grade: LARGE }), gateText({ grade: { ...LARGE, grade: "small" } })]);
  const [plan, gate] = both.split("## Ready to build?");
  const times = (text: string | undefined, re: RegExp): number => [...(text ?? "").matchAll(re)].length;
  assert.equal(times(plan, /The debate costs more: usually 6 more AI calls/g), 1);
  assert.equal(times(gate, /The debate about the plan has already taken 6 more AI calls, not counting repeated ones\./g), 1);
  assert.equal(times(gate, /more AI calls/g), 1);
  assert.equal(times(gate, /up to four times as many builder turns/g), 1);
  assert.doesNotMatch(neither.split("## Ready to build?")[1] ?? "", /debate about the plan has|Two builders/);
});
