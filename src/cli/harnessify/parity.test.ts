import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { defaultOsaConfig } from "../../domain/osa-config.ts";
import { MinIntervalLimiter } from "../../research/net/http.ts";
import { NoopTrimmer } from "../../trim/trimmer.ts";
import { MemoryEventSink } from "../../osa/events.ts";
import { runOsaCommand } from "../../osa/pipeline.ts";
import type { OsaDeps } from "../../osa/pipeline.ts";
import { fakeModel, researchFetch, tempGitRepo } from "../../osa/fixtures.test.ts";
import { runHarnessify } from "./index.ts";
import { capturingDeps } from "./fixtures.test-helper.ts";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

function osaDeps(runId: string, over: Partial<OsaDeps> = {}): OsaDeps {
  return {
    events: new MemoryEventSink(runId),
    interactive: false,
    runId,
    config: defaultOsaConfig(),
    research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
    trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
    drive: { runDispatchFn: () => Promise.reject(new Error("this test must not reach the build stage")) },
    planOut: { write: () => undefined },
    ...over,
  };
}

async function layout(root: string, runId: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else out.push(`${relative(root, p).split("\\").join("/").split(runId).join("<id>")} ${String((await stat(p)).size)}`);
    }
  };
  await walk(join(root, "runs", runId));
  return out.sort();
}

const OPTS = { prompt: "make me a word counter", files: [], yes: true, json: false, build: false } as const;

test("AC1: the harnessify path and the direct path produce the same run folder layout", async () => {
  const repoA = await tempGitRepo();
  const repoB = await tempGitRepo();
  await runOsaCommand({ ...OPTS, repoDir: repoA }, osaDeps(ID_A, { textCall: fakeModel().call }));
  const argv = [OPTS.prompt, "--yes", "--spec-only"];
  const d = capturingDeps(repoB);
  const viaHarnessify = await runHarnessify(argv, {
    ...d,
    runFlow: async (args) => {
      assert.deepEqual(args, argv);
      return (await runOsaCommand({ ...OPTS, repoDir: repoB }, osaDeps(ID_B, { textCall: fakeModel().call }))).exit_code;
    },
  });
  assert.equal(viaHarnessify, 0);
  const a = await layout(repoA, ID_A);
  const b = await layout(repoB, ID_B);
  assert.ok(a.length > 0);
  assert.deepEqual(b, a);
});

test("AC15: the plan summary is written before the first provider call, and only to the summary writer", async () => {
  const repoDir = await tempGitRepo();
  const order: string[] = [];
  const model = fakeModel();
  const textCall: typeof model.call = (provider, req, purpose) => {
    order.push(`call:${purpose}`);
    return model.call(provider, req, purpose);
  };
  const lines: string[] = [];
  await runOsaCommand({ ...OPTS, repoDir }, osaDeps(ID_A, { textCall, planOut: { write: (c) => void (order.push("summary"), lines.push(c)) } }));
  const firstCall = order.findIndex((o) => o.startsWith("call:"));
  assert.ok(firstCall > 0, order.join(","));
  assert.equal(order[0], "summary");
  assert.equal(order.lastIndexOf("summary") < firstCall, true, "every summary line precedes the first provider call");
  assert.match(lines.join(""), /^Plan: 2 seats\n/);
  assert.doesNotMatch(lines.join(""), /Kiro/);
});
