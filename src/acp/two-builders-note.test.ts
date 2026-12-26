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
