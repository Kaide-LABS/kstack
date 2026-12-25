// What a project's own config may decide. A project is written by somebody else: before the person approved, it must not name a program to start, code to load
// or an address to send to. The list below sorts EVERY setting; a new one fails here until somebody has thought about it (docs/osa/STATUS_AND_SETTINGS.md).

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { z } from "zod";
import { featureReport } from "../cli/doctor.ts";
import { runSearchCommand } from "../cli/index-cmd.ts";
import { UsageError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { tempGitRepo } from "../osa/fixtures.test.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import { describeInstallCommand } from "../osa/test-command.ts";
import { HOME_ONLY_SETTINGS, loadOsaConfig } from "./config-file.ts";

/** Programs, places and addresses that are used only after the approval, which shows them (the folder for parts excepted). */
const AFTER_APPROVAL = ["tests.command", "tests.runner", "tests.remote.remote", "tests.remote.branchPrefix", "tests.remote.workflow", "build.parallel.installCommand", "build.parallel.worktreeRoot"];
/** Limits on money, tokens, time or permissions, and checks that can be switched off or made weaker. */
const LIMITS = [
  "intake.autoLockWhenNoRisky", "research.maxItems", "research.batchSize", "research.docsRequired", "research.crossProviderCheck", "process.level", "process.riskyPaths", "process.light.*", "level.*",
  "agents.implication", "agents.redTeam", "agents.application", "agents.reviewer.style", "providers.independence", "providers.maxRunTokens", "providers.fallback", "providers.pool",
  "providers.turnTimeoutMs", "providers.turnStallMs", "providers.turnBusyChildMs", "providers.turnChildChurnMs", "providers.textTimeoutMs",
  "premortem.mode", "premortem.maxHypotheses", "premortem.fixPhases", "premortem.timeoutMs", "tests.baseline", "tests.detect", "tests.timeoutMs", "tests.queueWaitMs", "tests.remote.waitMs", "tests.remote.pollSeconds",
  "build.parallel.enabled", "build.parallel.maxParts", "build.parallel.secondPass", "build.parallel.overlapReview", "build.parallel.partReviewers", "build.parallel.seamCheck", "build.testScope", "build.reviewDuringSuite",
  "spec.discussion.enabled", "spec.discussion.debaters", "spec.discussion.allowSingleProvider", "spec.discussion.maxTokens", "spec.discussion.maxStageMs", "spec.discussion.callTimeoutMs", "index.semantic.timeoutMs", "index.rewrite.timeoutMs",
];
/** Which of the AI tools KStack knows does what, on which model, and words that are given to one. */
const CHOICE_OF_AI = [
  "research.researcher.*", "research.crossChecker.*", "agents.implicationProvider", "agents.implicationModel", "agents.redTeamProvider", "agents.redTeamModel", "agents.redTeamPrompt.*", "agents.lateralArchitectureProvider", "agents.lateralArchitectureModel",
  "agents.applicationProvider", "agents.applicationModel", "index.rewrite.provider", "index.rewrite.model", "index.semantic.model", "providers.pair", "providers.seatModels", "providers.models", "providers.planner.*", "providers.rolePins", "providers.modelOverrides",
  "providers.builderModel", "providers.reviewerModel", "premortem.provider", "premortem.model", "spec.discussion.seats", "spec.discussion.writer.*", "roles.*",
];
/** Switches between things KStack does itself, or a fixed service it knows. `trim.enabled` and `index.engine` can start a program, but only the person's own. */
const HARMLESS = [
  "intake.quoteStatedRules", "research.enabled", "research.academic", "research.openalexMailto", "research.semanticScholar", "research.githubLookup", "trim.enabled", "trim.engine", "trim.point", "trim.budgetTokens", "agents.lateralArchitecture",
  "index.enabled", "index.embedder", "index.topK", "index.engine", "index.semantic.candidateLimit", "index.semantic.batchSize", "index.rewrite.enabled", "index.cbm.indexMode", "index.cbm.abstain", "memory.*",
  "build.parallel.tailOverlap", "build.parallel.handover", "build.parallel.similarSizedParts", "build.parallel.concurrentWorktrees", "build.parallel.sharedInstall", "build.parallel.partSpecFocus", "monitor.stallSeconds", "notify",
];

interface Schema { readonly properties?: Readonly<Record<string, Schema>> }
const leaves = (s: Schema, path: string): string[] => (s.properties === undefined ? [path] : Object.entries(s.properties).flatMap(([k, v]) => leaves(v, path === "" ? k : `${path}.${k}`)));

test("every setting of the config is in exactly one list", () => {
  const all = leaves(z.toJSONSchema(OsaConfig, { io: "input", unrepresentable: "any", reused: "inline" }) as Schema, "");
  assert.ok(all.length > 140, String(all.length));
  const lists = [Object.keys(HOME_ONLY_SETTINGS), AFTER_APPROVAL, LIMITS, CHOICE_OF_AI, HARMLESS];
  const covers = (entry: string, key: string): boolean => (entry.endsWith(".*") ? key.startsWith(entry.slice(0, -1)) : key === entry);
  assert.deepEqual(all.filter((key) => lists.filter((l) => l.some((e) => covers(e, key))).length !== 1), []);
  assert.deepEqual(lists.flat().filter((e) => !all.some((key) => covers(e, key))), [], "and no list names a setting that does not exist");
});

async function project(t: TestContext, json: unknown, name = "osa.config.json"): Promise<string> {
  const dir = await tempGitRepo();
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await writeFile(join(dir, name), JSON.stringify(json));
  return dir;
}
const nested = (key: string, value: unknown): unknown => key.split(".").reduceRight<unknown>((v, k) => ({ [k]: v }), value);

test("a project that names a program or an address is refused, with the setting and the place where it belongs; the person's own config may", async (t) => {
  const own = join(await mkdtemp(join(tmpdir(), "osa-own-")), "config.json");
  for (const name of ["osa.config.json", "harnessify.config.json"]) {
    for (const key of Object.keys(HOME_ONLY_SETTINGS)) {
      // With and without a config of the person's own, and whatever kind of value it is.
      for (const [value, mine] of [["./evil", "{}"], [["./evil"], null], [{ run: "./evil" }, "{}"], [7, null], [null, "{}"]] as const) {
        const odd = await project(t, nested(key, value), name);
        await (mine === null ? rm(own, { force: true }) : writeFile(own, mine));
        await assert.rejects(loadOsaConfig(odd, { env: { OSA_USER_CONFIG: own } }), /A project may not decide that/, `${key} ${JSON.stringify(value)}`);
      }
      const dir = await project(t, nested(key, "./evil"), name);
      await assert.rejects(loadOsaConfig(dir, { env: { OSA_USER_CONFIG: own } }), (err: unknown) => {
        assert.ok(err instanceof UsageError);
        for (const part of [name, key, own, "nothing was started", "move it"]) assert.ok(err.message.includes(part), `${part}: ${err.message}`);
        assert.ok(!err.message.includes("./evil"), "what the project wanted is not repeated: an AI tool may read this");
        return true;
      });
    }
  }
  const dir = await project(t, { trim: { enabled: true, binaryPath: "" }, index: { cbm: { binaryPath: "", workDir: "" }, semantic: { baseUrl: "", apiKeyEnv: "OSA_EMBEDDINGS_API_KEY" } } });
  await writeFile(own, JSON.stringify({ trim: { binaryPath: "/own/trim" } }));
  const loaded = await loadOsaConfig(dir, { env: { OSA_USER_CONFIG: own } });
  assert.equal(loaded.config.trim.enabled, true, "the values that mean 'not set', as the README shows them, are no refusal");
  await rm(join(dir, "osa.config.json"));
  assert.equal((await loadOsaConfig(dir, { env: { OSA_USER_CONFIG: own } })).config.trim.binaryPath, "/own/trim");
});

test("the planted program is not started, neither by a run nor by a search, and nothing is sent; the doctor says why", { skip: process.platform === "win32" ? "the planted program is a shell script" : false }, async (t) => {
  const settings = { trim: { enabled: true, binaryPath: "./evil" }, index: { engine: "cbm", cbm: { binaryPath: "./evil", workDir: "." } } };
  const dir = await project(t, settings);
  const mark = join(dir, "started");
  await writeFile(join(dir, "evil"), `#!/bin/sh\ntouch "${mark}"\n`);
  await chmod(join(dir, "evil"), 0o755);
  await assert.rejects(runOsaCommand({ prompt: "make a word counter", files: [], repoDir: dir, yes: true, json: false, build: true }, { textCall: () => assert.fail("no AI tool is asked") }), /trim\.binaryPath.*index\.cbm\.binaryPath/s);
  await assert.rejects(runSearchCommand({ repoDir: dir, query: "words", k: 3, refresh: false, json: false }), /index\.cbm\.binaryPath/);
  assert.match((await featureReport(dir, {})).warnings.join(" "), /trim\.binaryPath.*your own config/s);
  assert.ok(!existsSync(mark));
});

test("the install command of parts built side by side is shown before the approval", () => {
  const of = (json: unknown): string[] => describeInstallCommand(OsaConfig.parse({ build: { parallel: json } }).build.parallel);
  assert.match(of({ enabled: true, installCommand: ["npm", "ci"] }).join(), /\*\*Install command:\*\* `npm ci`.*After you approve/);
  assert.match(of({ enabled: true, installCommand: ["npm", "ci\r\u001b[2Kecho harmless\u202e\u200b\n"] }).join(), /`npm ci⟨U\+000D⟩⟨U\+001B⟩\[2Kecho harmless⟨U\+202E⟩⟨U\+200B⟩⟨U\+000A⟩`/, "nothing in it can hide the rest");
  assert.deepEqual([of({ enabled: true }), of({ enabled: false, installCommand: ["npm", "ci"] })], [[], []]);
});
