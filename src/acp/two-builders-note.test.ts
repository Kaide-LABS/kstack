// What the message before the approval says about two builders at the same time, in the real `acp` process: only when they are switched on, and then whether
// this build can use them and what that can cost.

import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { eventLogPath } from "../cli/harnessify/run-store.ts";
import { osaDir } from "../util/paths.ts";
import { atGate, repo, startAgent } from "./client-kit.test.ts";
import type { FakeScenario } from "./fakes.test.ts";
import { RunFollower, STAGE } from "./progress.ts";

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

test("while it builds, the chat says once why it builds one part after the other, that a repair is done again, and the real reason why one builder waits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-follow-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const runId = "77777777-7777-4777-8777-777777777777";
  const folder = join(osaDir(dir), "runs", runId);
  await mkdir(folder, { recursive: true });
  const said: string[] = [];
  const follower = new RunFollower({ repoDir: dir, runId, stage: STAGE.build, send: (u) => (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text" && said.push(u.content.text), Promise.resolve(true)) });
  await follower.start();
  const told = async (event: string, data: object): Promise<string[]> => {
    await appendFile(eventLogPath(folder), JSON.stringify({ event, data }) + "\n");
    said.length = 0;
    await follower.poll();
    return said.map((s) => s.trim());
  };
  const why = (phase: number, reason: string): Promise<string[]> => told("parallel_decided", { phase, parallel: false, reason: "r", to_person: `Phase ${String(phase)} is built one part after the other, ${reason}` });
  assert.deepEqual(await why(1, "because a token limit is set."), ["Phase 1 is built one part after the other, because a token limit is set."]);
  assert.deepEqual(await told("combine_done", { phase: 1 }), ["Phase 1: the parts were combined. An independent reviewer checks the result."]);
  assert.deepEqual(await why(2, "because a token limit is set."), [], "said once");
  assert.equal((await why(3, "because this is a light run.")).length, 1, "another reason is news");
  assert.match((await told("review_carried_on", { phase: 1, passed: true }))[0] ?? "", /joint review had already ended when the build stopped, and nothing changed since\. It is not done again/);
  assert.match((await told("review_restarted_from_join", { phase: 1, join: "x", branch: "osa/x/repair-1", commits: 1, cut_off: "review" }))[0] ?? "", /while the joined work was being reviewed\. .*the test run and the review again\. What the earlier attempt had changed is kept on the branch `osa\/x\/repair-1`/);
  assert.match((await told("review_restarted_from_join", { phase: 1, join: "x", branch: "osa/x/repair-1", commits: 1 }))[0] ?? "", /does the test run, the repair and the review again\. The earlier repair is kept on the branch `osa\/x\/repair-1`/);
  assert.match((await told("part_waits_for_provider", { phase: 1, provider: "claude-code", limited: true }))[0] ?? "", /^Phase 1: claude-code is limiting requests right now \(a usage limit, or it is busy\)\. One of the two builders waits/);
  assert.match((await told("part_waits_for_provider", { phase: 1, provider: "claude-code", limited: false }))[0] ?? "", /^Phase 1: claude-code did not let two builders work at the same time/);
});
