import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { featureReport } from "../cli/doctor.ts";
import { UsageError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { NO_EXPLICIT_KEYS, describeFeatures } from "../features/features.ts";
import { loadOsaConfig, userConfigPath } from "./config-file.ts";

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(`${tmpdir()}/osa-config-test-`);
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("loadOsaConfig: no file -> defaults, source null, no warnings", async () => {
  await withDir(async (dir) => {
    const r = await loadOsaConfig(dir);
    assert.equal(r.source, null);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.config.research.academic, true);
  });
});

test("loadOsaConfig: osa.config.json is read", async () => {
  await withDir(async (dir) => {
    await writeFile(`${dir}/osa.config.json`, JSON.stringify({ research: { academic: false } }));
    const r = await loadOsaConfig(dir);
    assert.equal(r.source, "osa.config.json");
    assert.equal(r.config.research.academic, false);
    assert.deepEqual(r.warnings, []);
  });
});

test("loadOsaConfig: a removed setting still loads, is dropped, and is warned about", async () => {
  await withDir(async (dir) => {
    await writeFile(`${dir}/osa.config.json`, JSON.stringify({ intake: { autoLockWhenNoRisky: false }, index: { embedder: "local" } }));
    const r = await loadOsaConfig(dir);
    assert.equal("autoLockWhenNoRisky" in r.config.intake, false);
    assert.equal("embedder" in r.config.index, false);
    assert.deepEqual(r.warnings, [
      'osa.config.json: "intake.autoLockWhenNoRisky" is no longer a setting and is ignored.',
      'osa.config.json: "index.embedder" is no longer a setting and is ignored.',
    ]);
  });
});

test("loadOsaConfig: invalid JSON and invalid shape are UsageErrors", async () => {
  await withDir(async (dir) => {
    await writeFile(`${dir}/osa.config.json`, "{ not json");
    await assert.rejects(loadOsaConfig(dir), UsageError);
    await writeFile(`${dir}/osa.config.json`, JSON.stringify({ trim: { engine: "gzip" } }));
    await assert.rejects(loadOsaConfig(dir), UsageError);
  });
});

// ---- the user-level defaults file (~/.osa/config.json, or OSA_USER_CONFIG) ----------------------------------------------------------------------

interface UserCtx {
  /** The repo folder (its osa.config.json exists only when `repoJson` was given). */
  readonly dir: string;
  /** An env that points OSA_USER_CONFIG at the user file in the temp folder. */
  readonly env: NodeJS.ProcessEnv;
  readonly userPath: string;
}

async function withUser(repoJson: unknown, userText: string | undefined, fn: (ctx: UserCtx) => Promise<void>): Promise<void> {
  await withDir(async (root) => {
    const userPath = `${root}/user-home/config.json`;
    const dir = `${root}/repo`;
    await mkdir(`${root}/user-home`, { recursive: true });
    await mkdir(dir, { recursive: true });
    if (repoJson !== undefined) await writeFile(`${dir}/osa.config.json`, typeof repoJson === "string" ? repoJson : JSON.stringify(repoJson));
    if (userText !== undefined) await writeFile(userPath, userText);
    await fn({ dir, env: { OSA_USER_CONFIG: userPath }, userPath });
  });
}

test("user config: an absent user file changes nothing (same config, source, warnings, explicit, pairSet)", async () => {
  await withUser({ research: { academic: false } }, undefined, async ({ dir, env }) => {
    const withEnv = await loadOsaConfig(dir, { env });
    const plain = await loadOsaConfig(dir, { env: {}, homedir: () => `${dir}/no-such-home` });
    assert.deepEqual(withEnv, plain);
    assert.equal(withEnv.userConfig, undefined);
    assert.deepEqual(withEnv.warnings, []);
  });
  await withUser(undefined, undefined, async ({ dir, env }) => {
    const r = await loadOsaConfig(dir, { env });
    assert.deepEqual(r, { config: OsaConfig.parse({}), source: null, warnings: [], explicit: NO_EXPLICIT_KEYS, pairSet: false });
  });
});

test("user config: build.parallel.enabled true from the user file reaches the merged config, with one warning naming the file", async () => {
  await withUser(undefined, JSON.stringify({ build: { parallel: { enabled: true } } }), async ({ dir, env, userPath }) => {
    const r = await loadOsaConfig(dir, { env });
    assert.equal(r.config.build.parallel.enabled, true);
    assert.equal(r.source, null, "there is still no repo file");
    assert.equal(r.userConfig, userPath);
    assert.equal(r.warnings.length, 1);
    assert.ok(r.warnings[0]?.includes(userPath));
    assert.equal(r.pairSet, false, "auto-selection of the seats is untouched");
  });
});

test("user config: the repo file wins over the user file; sibling keys from both survive; arrays are replaced", async () => {
  const user = { build: { parallel: { enabled: true, maxParts: 2 } }, research: { academic: false, maxItems: 3 }, tests: { command: ["npm", "test"] } };
  const repo = { build: { parallel: { enabled: false } }, research: { maxItems: 5 }, tests: { command: ["pytest"] } };
  await withUser(repo, JSON.stringify(user), async ({ dir, env }) => {
    const r = await loadOsaConfig(dir, { env });
    assert.equal(r.source, "osa.config.json");
    assert.equal(r.config.build.parallel.enabled, false, "repo false beats user true");
    assert.equal(r.config.build.parallel.maxParts, 2, "a sibling only the user file sets is kept");
    assert.equal(r.config.research.maxItems, 5, "repo wins on a shared key");
    assert.equal(r.config.research.academic, false, "a sibling only the user file sets is kept");
    assert.deepEqual(r.config.tests.command, ["pytest"], "arrays are replaced, not concatenated");
  });
});

test("user config: a bad user file is a loud UsageError naming the file", async () => {
  await withUser(undefined, "{ not json", async ({ dir, env, userPath }) => {
    await assert.rejects(loadOsaConfig(dir, { env }), (e: unknown) => e instanceof UsageError && e.message.includes(userPath) && /not valid JSON/.test(e.message));
  });
  await withUser({ research: { academic: false } }, JSON.stringify({ build: { paralel: { enabled: true } } }), async ({ dir, env, userPath }) => {
    await assert.rejects(loadOsaConfig(dir, { env }), (e: unknown) => e instanceof UsageError && e.message.includes(userPath) && !e.message.includes("osa.config.json"));
  });
  await withUser(undefined, JSON.stringify({ trim: { engine: "gzip" } }), async ({ dir, env, userPath }) => {
    await assert.rejects(loadOsaConfig(dir, { env }), (e: unknown) => e instanceof UsageError && e.message.includes(userPath));
  });
});

test("user config: a bad REPO file still names the repo file, even with a good user file", async () => {
  await withUser({ trim: { engine: "gzip" } }, JSON.stringify({ research: { academic: false } }), async ({ dir, env, userPath }) => {
    await assert.rejects(loadOsaConfig(dir, { env }), (e: unknown) => e instanceof UsageError && e.message.includes(`${dir}/osa.config.json`) && !e.message.includes(userPath));
  });
});

test("user config: an unreadable user path (a folder) is a loud UsageError naming it", async () => {
  await withDir(async (dir) => {
    await mkdir(`${dir}/as-folder`);
    await assert.rejects(loadOsaConfig(dir, { env: { OSA_USER_CONFIG: `${dir}/as-folder` } }), (e: unknown) => e instanceof UsageError && e.message.includes(`${dir}/as-folder`));
  });
});

test("user config: providers.pair or roles in the user file count as set explicitly, as if in the repo file", async () => {
  await withUser(undefined, JSON.stringify({ providers: { pair: ["claude-code", "codex-cli"] } }), async ({ dir, env }) => {
    const r = await loadOsaConfig(dir, { env });
    assert.equal(r.pairSet, true);
    assert.deepEqual(r.config.providers.pair, ["claude-code", "codex-cli"]);
  });
  await withUser(undefined, JSON.stringify({ roles: { planner: { provider: "claude-code" }, builder: { provider: "codex-cli" } } }), async ({ dir, env }) => {
    assert.equal((await loadOsaConfig(dir, { env })).pairSet, true);
  });
  await withUser(undefined, JSON.stringify({ providers: { independence: "off" } }), async ({ dir, env }) => {
    assert.equal((await loadOsaConfig(dir, { env })).pairSet, false, "providers without pair leave the auto-selection alone");
  });
});

test("user config: the feature switches report where they came from (a repo value outranks the user file)", async () => {
  await withUser({ trim: { enabled: false } }, JSON.stringify({ trim: { enabled: true }, intake: { quoteStatedRules: true } }), async ({ dir, env }) => {
    const r = await loadOsaConfig(dir, { env });
    assert.deepEqual({ ...r.explicit }, { indexEngine: false, trim: true, quoteStatedRules: true, fromUser: { indexEngine: false, trim: false, quoteStatedRules: true } });
    const states = describeFeatures(r.config, r.explicit);
    assert.equal(states.find((s) => s.id === "trim.enabled")?.source, "config");
    assert.equal(states.find((s) => s.id === "intake.quoteStatedRules")?.source, "user-config");
    assert.equal(states.find((s) => s.id === "index.engine")?.source, "default");
  });
});

test("user config: under the node test runner the real home is never read unless OSA_USER_CONFIG is set", () => {
  const boom = (): string => {
    throw new Error("homedir must not be asked");
  };
  assert.equal(userConfigPath({ NODE_TEST_CONTEXT: "child-v8" }, boom), null);
  assert.equal(userConfigPath({ NODE_TEST_CONTEXT: "child-v8", OSA_USER_CONFIG: "/x/c.json" }, boom), "/x/c.json");
  assert.equal(userConfigPath({}, () => "/home/u"), join("/home/u", ".osa", "config.json"));
  assert.equal(userConfigPath({ OSA_USER_CONFIG: "  " }, () => "/home/u"), join("/home/u", ".osa", "config.json"), "a blank override is ignored");
});

test("user config: with a fake home, NODE_TEST_CONTEXT hides its config.json and without it the file is read", async () => {
  await withDir(async (dir) => {
    await mkdir(`${dir}/home/.osa`, { recursive: true });
    await writeFile(`${dir}/home/.osa/config.json`, JSON.stringify({ build: { parallel: { enabled: true } } }));
    const homedir = (): string => `${dir}/home`;
    assert.equal((await loadOsaConfig(dir, { env: { NODE_TEST_CONTEXT: "child-v8" }, homedir })).config.build.parallel.enabled, false);
    assert.equal((await loadOsaConfig(dir, { env: {}, homedir })).config.build.parallel.enabled, true);
  });
});

test("user config: the default (process.env) path reads the file named by OSA_USER_CONFIG, and the doctor feature report sees it", async () => {
  const saved = process.env["OSA_USER_CONFIG"];
  await withUser(undefined, JSON.stringify({ trim: { enabled: true } }), async ({ dir, userPath }) => {
    process.env["OSA_USER_CONFIG"] = userPath;
    try {
      assert.equal((await loadOsaConfig(dir)).config.trim.enabled, true);
      const report = await featureReport(dir, {});
      assert.equal(report.features?.find((f) => f.id === "trim.enabled")?.source, "user-config");
      process.env["OSA_USER_CONFIG"] = `${dir}/none.json`;
      assert.equal(((await featureReport(dir, {})).features ?? []).find((f) => f.id === "trim.enabled")?.source, "default");
    } finally {
      if (saved === undefined) delete process.env["OSA_USER_CONFIG"];
      else process.env["OSA_USER_CONFIG"] = saved;
    }
  });
});
