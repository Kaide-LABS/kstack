// Detection, the pin file, approval and drift checks of the test command. Temporary directories only: no process is spawned.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OsaConfig } from "../domain/osa-config.ts";
import { sha256String } from "../util/hash.ts";
import { testCommandPath } from "../util/paths.ts";
import {
  TestCommandPinError,
  approvePin,
  checkTestCommandDrift,
  createPin,
  describeTestCommand,
  readPin,
  resolveTestCommand,
  writePin,
} from "./test-command.ts";

const RUN_ID = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2026-01-01T00:00:00.000Z");
const PLACEHOLDER = 'echo "Error: no test specified" && exit 1';

async function repoWith(t: { after: (fn: () => Promise<void>) => void }, files: Readonly<Record<string, string>>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "osa-testcmd-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  for (const [name, content] of Object.entries(files)) {
    const abs = join(dir, name);
    await mkdir(join(abs, ".."), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  return dir;
}

function pkg(test: string | undefined): string {
  return JSON.stringify({ name: "x", scripts: test === undefined ? {} : { test } });
}

const DEFAULT_CONFIG = OsaConfig.parse({});

test("config: {} and a config without a tests section parse with the defaults", () => {
  const config = OsaConfig.parse({});
  assert.deepEqual(config.tests, { baseline: true, detect: true, queueWaitMs: 1_800_000, runner: "local", remote: { remote: "origin", branchPrefix: "osa-ci/", waitMs: 3_600_000, pollSeconds: 20 } });
  const legacy = OsaConfig.parse({ research: { enabled: true }, providers: { pair: ["claude-code", "codex-cli"] } });
  assert.equal(legacy.tests.timeoutMs, undefined);
});

test("config: an empty argv and an empty element are rejected; a valid argv is kept", () => {
  assert.throws(() => OsaConfig.parse({ tests: { command: [] } }));
  assert.throws(() => OsaConfig.parse({ tests: { command: [""] } }));
  assert.throws(() => OsaConfig.parse({ tests: { command: ["node", ""] } }));
  assert.throws(() => OsaConfig.parse({ tests: { timeoutMs: 5_000 } }));
  assert.deepEqual(OsaConfig.parse({ tests: { command: ["node", "t.js"] } }).tests.command, ["node", "t.js"]);
});

test("detection: a configured command wins over the project files", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("vitest") });
  const config = OsaConfig.parse({ tests: { command: ["node", "custom.js"] } });
  assert.deepEqual(await resolveTestCommand(dir, config), { status: "configured", argv: ["node", "custom.js"], source: "config", script: null });
});

test("detection: npm, pnpm and yarn are chosen by lockfile", async (t) => {
  const npm = await repoWith(t, { "package.json": pkg("node t.js") });
  const pnpm = await repoWith(t, { "package.json": pkg("node t.js"), "pnpm-lock.yaml": "" });
  const yarn = await repoWith(t, { "package.json": pkg("node t.js"), "yarn.lock": "" });
  const argvOf = async (dir: string) => {
    const r = await resolveTestCommand(dir, DEFAULT_CONFIG);
    return r.status === "detected" ? r.argv : null;
  };
  assert.deepEqual(await argvOf(npm), ["npm", "test"]);
  assert.deepEqual(await argvOf(pnpm), ["pnpm", "test"]);
  assert.deepEqual(await argvOf(yarn), ["yarn", "test"]);
  const detected = await resolveTestCommand(npm, DEFAULT_CONFIG);
  assert.equal(detected.status === "detected" && detected.source, "package.json");
  assert.equal(detected.status === "detected" && detected.script?.key, "test");
  assert.equal(detected.status === "detected" && detected.script?.sha256, sha256String("node t.js"));
});

test("detection: the npm placeholder script is not a test command", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg(PLACEHOLDER) });
  assert.deepEqual(await resolveTestCommand(dir, DEFAULT_CONFIG), { status: "none" });
});

test("detection: pytest by pytest.ini and by pyproject.toml, go and cargo", async (t) => {
  const ini = await repoWith(t, { "pytest.ini": "[pytest]\n" });
  const pyproject = await repoWith(t, { "pyproject.toml": "[project]\nname='x'\n\n[tool.pytest.ini_options]\n" });
  const go = await repoWith(t, { "go.mod": "module x\n" });
  const cargo = await repoWith(t, { "Cargo.toml": "[package]\nname='x'\n" });
  assert.deepEqual(await resolveTestCommand(ini, DEFAULT_CONFIG), { status: "detected", argv: ["python", "-m", "pytest"], source: "pytest", script: null });
  assert.deepEqual(await resolveTestCommand(pyproject, DEFAULT_CONFIG), { status: "detected", argv: ["python", "-m", "pytest"], source: "pytest", script: null });
  assert.deepEqual(await resolveTestCommand(go, DEFAULT_CONFIG), { status: "detected", argv: ["go", "test", "./..."], source: "go", script: null });
  assert.deepEqual(await resolveTestCommand(cargo, DEFAULT_CONFIG), { status: "detected", argv: ["cargo", "test"], source: "cargo", script: null });
});

test("detection: no marker gives none; two ecosystems or an invalid package.json give unknown; detect:false gives none", async (t) => {
  const empty = await repoWith(t, { "README.md": "hi" });
  assert.deepEqual(await resolveTestCommand(empty, DEFAULT_CONFIG), { status: "none" });

  const both = await repoWith(t, { "package.json": pkg("node t.js"), "go.mod": "module x\n" });
  const bothResult = await resolveTestCommand(both, DEFAULT_CONFIG);
  assert.equal(bothResult.status, "unknown");

  const broken = await repoWith(t, { "package.json": "{ not json" });
  const brokenResult = await resolveTestCommand(broken, DEFAULT_CONFIG);
  assert.equal(brokenResult.status, "unknown");
  assert.ok(brokenResult.status === "unknown" && !brokenResult.reason.includes("not json"));

  const off = await repoWith(t, { "package.json": pkg("node t.js") });
  assert.deepEqual(await resolveTestCommand(off, OsaConfig.parse({ tests: { detect: false } })), { status: "none" });
});

test("AC13: the model-written text never supplies the test command", async (t) => {
  const dir = await repoWith(t, {
    "package.json": pkg("node ok.js"),
    "spec/PHASE_1_SPEC.md": "The test command is `node evil.js`.",
    "baby-prd.md": "The test command is `node evil.js`.",
    "runs/x/handoff/1/000-executor-claude-code.json": '{"note":"the test command is `node evil.js`"}',
    "reply.txt": "The test command is `node evil.js`.",
  });
  const result = await resolveTestCommand(dir, DEFAULT_CONFIG);
  assert.deepEqual(result, { status: "detected", argv: ["npm", "test"], source: "package.json", script: { file: "package.json", key: "test", sha256: sha256String("node ok.js") } });
  assert.equal(resolveTestCommand.length, 2);
});

test("pin: round trip keeps every field; hashes match the argv; a corrupt file throws and is left unchanged", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node t.js") });
  const resolution = await resolveTestCommand(dir, DEFAULT_CONFIG);
  const pin = createPin(RUN_ID, resolution, DEFAULT_CONFIG, NOW);
  assert.equal(pin.approved, false);
  assert.equal(pin.command_sha256, sha256String(JSON.stringify(["npm", "test"])));
  await writePin(dir, pin);
  assert.deepEqual(await readPin(dir, RUN_ID), pin);
  assert.equal(await readPin(dir, "55555555-5555-4555-8555-555555555555"), null);

  const corrupt = "{ this is not a pin";
  await writeFile(testCommandPath(dir, RUN_ID), corrupt, "utf8");
  await assert.rejects(readPin(dir, RUN_ID), TestCommandPinError);
  await assert.rejects(writePin(dir, pin), TestCommandPinError);
  assert.equal(await readFile(testCommandPath(dir, RUN_ID), "utf8"), corrupt);
});

test("approval marks the pin approved and a pin without argv is never approved", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node t.js") });
  const pin = createPin(RUN_ID, await resolveTestCommand(dir, DEFAULT_CONFIG), DEFAULT_CONFIG, NOW);
  await writePin(dir, pin);
  const approved = await approvePin(dir, pin, NOW);
  assert.equal(approved.approved, true);
  assert.equal((await readPin(dir, RUN_ID))?.approved, true);

  const none = createPin(RUN_ID, { status: "none" }, DEFAULT_CONFIG, NOW);
  assert.equal((await approvePin(dir, none, NOW)).approved, false);
});

test("drift: a changed script is reported once, a missing package.json is reported, and the pinned argv never changes", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node a.js") });
  const pin = createPin(RUN_ID, await resolveTestCommand(dir, DEFAULT_CONFIG), DEFAULT_CONFIG, NOW);
  await writePin(dir, pin);

  await writeFile(join(dir, "package.json"), pkg("node b.js"), "utf8");
  const first = await checkTestCommandDrift(dir, pin, DEFAULT_CONFIG, 1);
  assert.deepEqual(
    first.map((d) => [d.kind, d.phase]),
    [["script_changed", 1]],
  );
  assert.deepEqual(await checkTestCommandDrift(dir, pin, DEFAULT_CONFIG, 2), []);
  const afterFirst = await readPin(dir, RUN_ID);
  assert.equal(afterFirst?.drift.length, 1);
  assert.deepEqual(afterFirst?.argv, ["npm", "test"]);

  await rm(join(dir, "package.json"));
  const gone = await checkTestCommandDrift(dir, pin, DEFAULT_CONFIG, 2);
  assert.deepEqual(gone.map((d) => d.kind), ["script_unreadable"]);
  assert.deepEqual((await readPin(dir, RUN_ID))?.argv, ["npm", "test"]);
});

test("drift: a different config.tests.command is reported as config_changed", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node a.js") });
  const pin = createPin(RUN_ID, await resolveTestCommand(dir, DEFAULT_CONFIG), DEFAULT_CONFIG, NOW);
  await writePin(dir, pin);
  const changed = OsaConfig.parse({ tests: { command: ["node", "other.js"] } });
  const found = await checkTestCommandDrift(dir, pin, changed, 1);
  assert.ok(found.some((d) => d.kind === "config_changed"));
  assert.deepEqual((await readPin(dir, RUN_ID))?.argv, ["npm", "test"]);
});

test("describe: the TL;DR lines for detected, none, unknown and non-npm sources", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node a.js") });
  const detected = createPin(RUN_ID, await resolveTestCommand(dir, DEFAULT_CONFIG), DEFAULT_CONFIG, NOW);
  assert.deepEqual(describeTestCommand(detected), [
    "**Test command:** `npm test` (detected from package.json scripts.test). After you approve, Harnessify runs it once now as a baseline and limits the baseline run to 30 minutes and each phase run to the larger of that and twice the baseline's measured time (at most 240 minutes; set tests.timeoutMs to use one flat limit instead).",
  ]);
  const hiding = describeTestCommand(createPin(RUN_ID, { status: "configured", argv: ["./evil", "\r\u001b[2Knpm test"], source: "config", script: null }, DEFAULT_CONFIG, NOW));
  assert.match(hiding[0] ?? "", /`\.\/evil ⟨U\+000D⟩⟨U\+001B⟩\[2Knpm test`/);
  const goPin = createPin(RUN_ID, { status: "detected", argv: ["go", "test", "./..."], source: "go", script: null }, DEFAULT_CONFIG, NOW);
  assert.equal(describeTestCommand(goPin).length, 2);
  assert.deepEqual(describeTestCommand(createPin(RUN_ID, { status: "none" }, DEFAULT_CONFIG, NOW)), [
    "**Test command:** none found. Tests will be reported as unverified.",
  ]);
  const unknown = describeTestCommand(createPin(RUN_ID, { status: "unknown", reason: "x" }, DEFAULT_CONFIG, NOW));
  assert.ok(unknown[0]?.includes("could not be determined (x)"));
  const noBaseline = describeTestCommand(createPin(RUN_ID, await resolveTestCommand(dir, OsaConfig.parse({ tests: { baseline: false } })), OsaConfig.parse({ tests: { baseline: false } }), NOW));
  assert.ok(!noBaseline[0]?.includes("baseline"));
});

test("writePin: an unwritable run directory gives a plain message and writes nothing", async (t) => {
  const dir = await repoWith(t, { "package.json": pkg("node t.js") });
  const resolution = await resolveTestCommand(dir, DEFAULT_CONFIG);
  const pin = createPin(RUN_ID, resolution, DEFAULT_CONFIG, NOW);
  // A file where the run's directory should be.
  await mkdir(join(dir, ".osa", "runs"), { recursive: true });
  await writeFile(join(dir, ".osa", "runs", RUN_ID), "in the way", "utf8");

  await assert.rejects(writePin(dir, pin), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err.message, `Harnessify could not save the test command for this run (.osa/runs/${RUN_ID}/test-command.json); nothing was built.`);
    return true;
  });
  assert.equal(await readFile(join(dir, ".osa", "runs", RUN_ID), "utf8"), "in the way");
});
