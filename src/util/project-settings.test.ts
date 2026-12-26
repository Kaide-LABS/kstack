// What a project's own config may decide. A project is written by somebody else: before the person approved, it must not name a program to start, code to load
// or an address to send to; and where it and the person's own config both speak about a limit or a check, the stricter one wins. src/domain/setting-rules.ts has a
// rule for EVERY setting; a new one fails here until somebody has thought about it (docs/osa/STRICTER_LIMIT_WINS.md).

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
import { SETTING_RULES, describeSetByProject, ruleName, settingAt } from "../domain/setting-rules.ts";
import type { SettingRule } from "../domain/setting-rules.ts";
import { HOME_ONLY_SETTINGS, loadOsaConfig } from "./config-file.ts";
import type { LoadedOsaConfig } from "./config-file.ts";

interface Schema { readonly properties?: Readonly<Record<string, Schema>> }
const leaves = (s: Schema, path: string): string[] => (s.properties === undefined ? [path] : Object.entries(s.properties).flatMap(([k, v]) => leaves(v, path === "" ? k : `${path}.${k}`)));

test("every setting of the config has exactly one rule, and a number's rule knows its default", () => {
  const all = leaves(z.toJSONSchema(OsaConfig, { io: "input", unrepresentable: "any", reused: "inline" }) as Schema, "");
  assert.ok(all.length > 140, String(all.length));
  const names = Object.keys(SETTING_RULES);
  const covers = (name: string, key: string): boolean => key === name || key.startsWith(`${name}.`);
  assert.deepEqual(all.filter((key) => names.filter((n) => covers(n, key)).length !== 1), [], "each needs one line in src/domain/setting-rules.ts: may a project set it, and what is the strict side?");
  assert.deepEqual(names.filter((n) => !all.some((key) => covers(n, key))), [], "and no rule names a setting that does not exist");
  const defaults = OsaConfig.parse({ spec: {} });
  for (const key of all) {
    const rule = SETTING_RULES[ruleName(key) as string] as SettingRule;
    const usual = settingAt(defaults, key);
    if ((rule.kind === "lower" || rule.kind === "higher") && key !== "providers.maxRunTokens") assert.equal(typeof (usual ?? rule.usual), "number", key);
    if (rule.kind === "check") assert.ok(rule.order.includes((usual ?? rule.usual) as string), key);
    if (rule.kind === "join") assert.deepEqual(usual, [], key);
  }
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

/** Loads a project's config over the person's own (none when undefined). */
async function both(t: TestContext, theirs: unknown, mine?: unknown): Promise<LoadedOsaConfig> {
  const dir = await mkdtemp(join(tmpdir(), "osa-both-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await writeFile(join(dir, "osa.config.json"), JSON.stringify(theirs));
  if (mine !== undefined) await writeFile(join(dir, "own.json"), JSON.stringify(mine));
  return loadOsaConfig(dir, { env: { OSA_USER_CONFIG: join(dir, "own.json") } });
}
/** A valid value on each side of the default (or of 1,000,000 for the token cap): [stricter, looser]. Only where the schema has room. */
const around = (key: string, higher: boolean): [number | null, number | null] => {
  const usual = (settingAt(OsaConfig.parse({ spec: {} }), key) as number | undefined) ?? (SETTING_RULES[ruleName(key) as string] as { usual?: number }).usual ?? 1_000_000;
  const ok = (v: number): number | null => (OsaConfig.safeParse(nested(key, v)).success ? v : null);
  const [less, more] = [ok(usual > 1000 ? usual - 500 : usual - 1), ok(usual > 1000 ? usual + 500 : usual + 1)];
  return higher ? [more, less] : [less, more];
};

test("every number: the stricter of the two counts, a project may be stricter than the default and never looser", async (t) => {
  const keys = leaves(z.toJSONSchema(OsaConfig, { io: "input", unrepresentable: "any", reused: "inline" }) as Schema, "").filter((k) => ["lower", "higher"].includes((SETTING_RULES[ruleName(k) as string] as SettingRule).kind));
  assert.ok(keys.length > 30);
  for (const key of keys) {
    const [strict, loose] = around(key, (SETTING_RULES[ruleName(key) as string] as SettingRule).kind === "higher");
    const value = async (theirs: unknown, mine?: unknown): Promise<unknown> => settingAt((await both(t, nested(key, theirs), mine === undefined ? undefined : nested(key, mine))).config, key);
    if (strict !== null) assert.equal(await value(strict), strict, `${key}: a project may be stricter`);
    if (loose === null) continue;
    if (key !== "providers.maxRunTokens") assert.equal(await value(loose), settingAt(OsaConfig.parse(key.startsWith("spec.") ? { spec: {} } : {}), key), `${key}: the default holds`);
    assert.equal(await value(loose, loose), loose, `${key}: the person may allow it`);
    if (strict !== null) {
      assert.equal(await value(loose, strict), strict, `${key}: the person's own holds`);
      assert.equal(await value(strict, loose), strict, `${key}: the project's stricter one holds`);
    }
  }
});

test("every check: a project may switch it on, never weaken it against the person's word; where the person said nothing it may, and the approval says so", async (t) => {
  for (const [key, rule] of Object.entries(SETTING_RULES)) {
    if (rule.kind !== "check") continue;
    const [weak, strict] = [rule.order[0], rule.order.at(-1)];
    assert.equal(settingAt((await both(t, nested(key, weak), nested(key, strict))).config, key), strict, key);
    assert.equal(settingAt((await both(t, nested(key, strict), nested(key, weak))).config, key), strict, key);
    const alone = await both(t, nested(key, weak));
    assert.equal(settingAt(alone.config, key), weak, key);
    const usual = settingAt(OsaConfig.parse({ spec: {} }), key) ?? rule.usual;
    assert.equal(describeSetByProject(alone.setByProject).join().includes(`${rule.what} (${key} = ${String(weak)})`), weak !== usual, key);
    assert.deepEqual(alone.warnings, []);
  }
});

test("zero switches a no-progress limit off, so it is the loosest value", async (t) => {
  for (const key of ["providers.turnBusyChildMs", "providers.turnChildChurnMs"]) {
    assert.equal(settingAt((await both(t, nested(key, 0))).config, key), settingAt(OsaConfig.parse({}), key));
    assert.equal(settingAt((await both(t, nested(key, 0), nested(key, 5000))).config, key), 5000);
    assert.equal(settingAt((await both(t, nested(key, 5000), nested(key, 0))).config, key), 5000);
  }
});

test("lists that protect are joined, also when both are full", async (t) => {
  for (const key of ["process.riskyPaths", "level.hardPaths", "level.hardKeywords"]) {
    assert.deepEqual(settingAt((await both(t, nested(key, ["b", "a"]), nested(key, ["a"]))).config, key), ["a", "b"]);
    assert.deepEqual(settingAt((await both(t, nested(key, []), nested(key, ["a"]))).config, key), ["a"], "an empty list takes nothing away");
    const many = (c: string): string[] => Array.from({ length: 100 }, (_, i) => `${c}${String(i)}`);
    assert.equal((settingAt((await both(t, nested(key, many("a")), nested(key, many("b")))).config, key) as string[]).length, 200);
  }
});

test("the pool: the project chooses the tools, how many run at once is the person's or 1", async (t) => {
  const theirs = { providers: { pool: [{ provider: "codex", model: "their words", maxConcurrent: 4 }, { provider: "claude-code", maxConcurrent: 3 }] } };
  const at = (l: LoadedOsaConfig): number[] | undefined => l.config.providers.pool?.map((p) => p.maxConcurrent);
  const alone = await both(t, theirs);
  assert.deepEqual(at(alone), [1, 1]);
  assert.match(describeSetByProject(alone.setByProject).join(), /AI tools and models: providers\.pool/);
  const line = /put this into your own config, .*own\.json: (.*)$/.exec(alone.warnings.join())?.[1] ?? "";
  assert.ok(!alone.warnings.join().includes("their words"), "the project's text is not repeated");
  assert.deepEqual(at(await both(t, theirs, JSON.parse(line))), [4, 3], "the line it names does what it says");
  const mixed = await both(t, theirs, { providers: { pool: [{ provider: "codex-cli", maxConcurrent: 2 }] } });
  assert.deepEqual(at(mixed), [2, 1]);
});

test("what is said: once, short, with a line for the own config that works; nothing for an ordinary project", async (t) => {
  assert.deepEqual([(await both(t, {})).warnings, (await both(t, {})).setByProject], [[], undefined]);
  const defaults = await both(t, OsaConfig.parse({ spec: {} }));
  assert.deepEqual([defaults.warnings, defaults.setByProject], [[], { commands: [], ai: ["providers.pair"], weaker: [] }], "defaults written out are no news, only the pair is a choice");
  const parts = { build: { parallel: { enabled: true, maxParts: 5 } }, tests: { timeoutMs: 3_600_000 } };
  const capped = await both(t, parts);
  assert.equal(capped.warnings.length, 1);
  assert.match(capped.warnings[0] as string, /asks for more than the default\. The default counts: build\.parallel\.maxParts 2 \(not 5\), tests\.timeoutMs 1800000 \(not 3600000\)\. If you want more/);
  const allowed = await both(t, parts, JSON.parse(/: (\{.*\})$/.exec(capped.warnings[0] as string)?.[1] ?? ""));
  assert.deepEqual([allowed.config.build.parallel.maxParts, allowed.config.tests.timeoutMs, allowed.warnings.length], [5, 3_600_000, 1], "only the note that the own config was applied");
  const own = await both(t, { providers: { maxRunTokens: 900_000_000 } }, { providers: { maxRunTokens: 50_000 } });
  assert.equal(own.config.providers.maxRunTokens, 50_000);
  assert.match(own.warnings.join(), /less strict values than your own config\. Yours count: providers\.maxRunTokens 50000 \(not 900000000\)\./);
  assert.ok(!(await both(t, { build: { parallel: { maxParts: 900 } } })).warnings.join().includes("put this"), "a value that would be refused is not offered");
  const said = describeSetByProject((await both(t, { tests: { command: ["true"] }, roles: { builder: { provider: "codex", model: "x" } }, agents: { application: false }, premortem: { timeoutMs: 1000 }, process: { level: "light" } })).setByProject, ["process.level"]);
  assert.deepEqual(said, ["**Set by the project's config, not by you:** commands: tests.command; AI tools and models: roles.builder; less strict or costlier than usual: the final check of the finished project (agents.application = false), less time for the pre-mortem (premortem.timeoutMs = 1000)."]);
});

test("a value that is no value of the setting is refused as before, and never hides the other file's", async (t) => {
  for (const bad of ["90000", null, {}, []]) {
    await assert.rejects(both(t, nested("providers.maxRunTokens", bad), nested("providers.maxRunTokens", 50_000)), /osa\.config\.json/, JSON.stringify(bad));
    await assert.rejects(both(t, nested("providers.maxRunTokens", 900_000), nested("providers.maxRunTokens", bad)), /own\.json/, JSON.stringify(bad));
    await assert.rejects(both(t, nested("agents.application", bad), nested("agents.application", true)), UsageError);
    await assert.rejects(both(t, nested("process.riskyPaths", ["a"]), nested("process.riskyPaths", bad === null || Array.isArray(bad) ? 5 : bad)), UsageError);
  }
});

test("the strict side of the settings where it is easy to get wrong", () => {
  const strict = Object.fromEntries(Object.entries(SETTING_RULES).flatMap(([key, rule]) => (rule.kind === "check" && rule.order.at(-1) !== true ? [[key, rule.order.at(-1)]] : [])));
  assert.deepEqual(strict, {
    "intake.autoLockWhenNoRisky": false, "agents.reviewer.style": "adversarial", "memory.global.capture": false, "memory.global.reuse.enabled": false, "providers.independence": "auto", "providers.fallback": "off",
    "premortem.mode": "on", "tests.runner": "local", "process.level": "full", "level.lightRisk": "refuse", "build.testScope": "full", "build.reviewDuringSuite": false, "build.parallel.enabled": false,
    "build.parallel.secondPass": "never", "build.parallel.seamCheck": "model", "spec.discussion.enabled": false, "spec.discussion.push": false, "spec.discussion.allowSingleProvider": false,
  });
  assert.deepEqual(Object.keys(SETTING_RULES).filter((k) => SETTING_RULES[k]?.kind === "higher"), ["tests.remote.pollSeconds"]);
  assert.deepEqual(Object.keys(HOME_ONLY_SETTINGS), ["trim.binaryPath", "index.semantic.baseUrl", "index.semantic.apiKeyEnv", "index.cbm.binaryPath", "index.cbm.workDir", "build.parallel.worktreeRoot", "allowProjectSettings"]);
});
