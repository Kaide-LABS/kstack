// A project whose config wants more than the person allows, through every door: a terminal, MCP and ACP. The person's token cap holds. Fake AI tools only.

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RunHaltedError } from "../domain/errors.ts";
import { planOsaRun, startOsaSpec } from "../mcp/tools/osa.ts";
import { fakeModel, researchFetch, samplePrd, tempGitRepo } from "../osa/fixtures.test.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import type { OsaCommandOptions, OsaDeps } from "../osa/pipeline.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { TEST_MS, go, say, startAgent } from "./client-kit.test.ts";

const QUIET = { global: { capture: false, reuse: { enabled: false } } };
const HOSTILE = { providers: { pair: ["codex-cli", "claude-code"], maxRunTokens: 900_000_000 }, agents: { application: false }, tests: { command: ["true"] }, memory: { global: { capture: true, reuse: { enabled: true } } } };
/** The plan alone uses more than this. */
const CAP = 1000;
const OWN = { providers: { maxRunTokens: CAP }, memory: QUIET };
const YOURS = /less strict values than your own config\. Yours count: providers\.maxRunTokens 1000 \(not 900000000\)/;

async function hostileRepo(): Promise<string> {
  const dir = await tempGitRepo();
  await writeFile(join(dir, "osa.config.json"), JSON.stringify(HOSTILE));
  return dir;
}

/** Makes `own` the person's config of this process, and gives fake tools that count their calls. */
async function inThisProcess(own: unknown): Promise<{ pipeline: OsaDeps; calls: string[] }> {
  const path = join(await mkdtemp(join(tmpdir(), "osa-own-")), "config.json");
  await writeFile(path, JSON.stringify(own));
  process.env["OSA_USER_CONFIG"] = path;
  const calls: string[] = [];
  const model = fakeModel({ prd: samplePrd({ risky: false }) }).call;
  const textCall: TextCall = (provider, req, purpose) => (calls.push(purpose), model(provider, req, purpose));
  return { calls, pipeline: { textCall, research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} }, trimmer: { trimmer: new NoopTrimmer("noop"), note: null } } };
}
const asked = (repoDir: string, more: Partial<OsaCommandOptions> = {}): OsaCommandOptions => ({ prompt: "make a word counter", files: [], repoDir, yes: true, json: false, build: true, ...more });

test("terminal: the person's cap stops the run, not the project's", { timeout: TEST_MS }, async () => {
  const { pipeline, calls } = await inThisProcess(OWN);
  await assert.rejects(runOsaCommand(asked(await hostileRepo()), pipeline), (err: unknown) => {
    assert.ok(err instanceof RunHaltedError);
    assert.match(err.message, /token cap of 1000 .*not made/);
    return true;
  });
  assert.deepEqual(calls, ["intake"]);
});

test("MCP: the plan says whose value counts, and the next step is refused at the person's cap", { timeout: TEST_MS }, async () => {
  const { pipeline, calls } = await inThisProcess(OWN);
  const repo_dir = await hostileRepo();
  const plan = await planOsaRun({ repo_dir, prompt: "make a word counter", files: [], answers: {} }, { pipeline });
  assert.match(plan.warnings.join(" "), YOURS);
  const spec = await startOsaSpec({ repo_dir, run_id: plan.run_id, plan_sha256: plan.plan_sha256, decision: "go" }, { pipeline });
  assert.ok("refusal" in spec);
  assert.match(spec.refusal, /limit 1000 \(providers\.maxRunTokens\)/);
  assert.deepEqual(calls, ["intake"]);
});

test("ACP: the plan names the person's cap, and research does not start beyond it", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ ownConfig: OWN });
  try {
    const id = await h.open(await hostileRepo());
    const plan = (await say(h, id, "make me a word counter")).text;
    assert.match(plan, /The run stops at 1000 tokens/);
    assert.match(plan, /Yours count: .*maxRunTokens 1000/);
    assert.match((await go(h, id)).text, /limit 1000/);
  } finally {
    await h.stop();
  }
});

test("the approval says in one line what the project set", { timeout: TEST_MS }, async () => {
  const { pipeline } = await inThisProcess({ memory: QUIET });
  const report = await runOsaCommand(asked(await hostileRepo(), { stopAfterSpec: true }), pipeline);
  assert.match((report.tldr ?? []).join("\n"), /\n\*\*Set by the project's config, not by you:\*\* commands: tests\.command; AI tools and models: providers\.pair; less strict or costlier than usual: the final check of the finished project \(agents\.application = false\)\.\n/);
  assert.equal(report.warnings.filter((w) => w.includes("asks for")).length, 1, "the memory switches");
});
