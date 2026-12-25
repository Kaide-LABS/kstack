// The project config is read from harnessify.config.json first, else osa.config.json; writes keep the file that exists (old name when neither does).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { writeCbmConfig } from "../code-index/cbm/install.ts";
import { loadOsaConfig, resolveConfigFile } from "./config-file.ts";

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "harnessify-config-lookup-")));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const NEW = "harnessify.config.json";
const OLD = "osa.config.json";
const put = (dir: string, name: string, json: unknown): Promise<void> => writeFile(join(dir, name), JSON.stringify(json));
const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

test("both files present: harnessify.config.json wins and one notice says osa.config.json is ignored", async () => {
  await withDir(async (dir) => {
    await put(dir, NEW, { research: { academic: false } });
    await put(dir, OLD, { research: { academic: true } });
    const r = await loadOsaConfig(dir);
    assert.equal(r.source, NEW);
    assert.equal(r.config.research.academic, false);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0] ?? "", /osa\.config\.json is ignored/);
    assert.equal((r.warnings[0] ?? "").includes("\n"), false);
  });
});

test("only osa.config.json: works as before, no notice", async () => {
  await withDir(async (dir) => {
    await put(dir, OLD, { research: { academic: false } });
    const r = await loadOsaConfig(dir);
    assert.equal(r.source, OLD);
    assert.equal(r.config.research.academic, false);
    assert.deepEqual(r.warnings, []);
  });
});

test("only harnessify.config.json: it is read, no notice", async () => {
  await withDir(async (dir) => {
    await put(dir, NEW, { research: { academic: false } });
    const r = await loadOsaConfig(dir);
    assert.equal(r.source, NEW);
    assert.equal(r.config.research.academic, false);
    assert.deepEqual(r.warnings, []);
  });
});

test("an invalid harnessify.config.json is reported under its own name", async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, NEW), "{ nope");
    await assert.rejects(loadOsaConfig(dir), (err: Error) => err.message.includes(NEW));
  });
});

test("resolveConfigFile: names the file a write would use", async () => {
  await withDir(async (dir) => {
    const none = await resolveConfigFile(dir);
    assert.deepEqual([normalize(none.path), none.name, none.exists, none.legacyIgnored], [join(dir, OLD), OLD, false, false]);
    await put(dir, OLD, {});
    const old = await resolveConfigFile(dir);
    assert.deepEqual([normalize(old.path), old.exists, old.legacyIgnored], [join(dir, OLD), true, false]);
    await put(dir, NEW, {});
    const both = await resolveConfigFile(dir);
    assert.deepEqual([normalize(both.path), both.exists, both.legacyIgnored], [join(dir, NEW), true, true]);
  });
});

const CBM = { index: { engine: "cbm" as const, cbm: { binaryPath: "/x/cbm", workDir: "/x/work" } } };

test("writes: neither file exists -> osa.config.json is created", async () => {
  await withDir(async (dir) => {
    const path = await writeCbmConfig(dir, CBM, join(dir, "home.json"));
    assert.equal(normalize(path), join(dir, OLD));
    assert.equal(await exists(join(dir, NEW)), false);
  });
});

test("writes: only harnessify.config.json exists -> it is updated and no osa.config.json appears", async () => {
  await withDir(async (dir) => {
    await put(dir, NEW, { research: { academic: false } });
    const path = await writeCbmConfig(dir, CBM, join(dir, "home.json"));
    assert.equal(normalize(path), join(dir, NEW));
    const written = JSON.parse(await readFile(path, "utf8")) as { research: { academic: boolean }; index: { engine: string } };
    assert.equal(written.research.academic, false);
    assert.equal(written.index.engine, "cbm");
    assert.equal(await exists(join(dir, OLD)), false);
  });
});

test("writes: only osa.config.json exists -> it is updated", async () => {
  await withDir(async (dir) => {
    await put(dir, OLD, { research: { academic: false } });
    assert.equal(normalize(await writeCbmConfig(dir, CBM, join(dir, "home.json"))), join(dir, OLD));
    assert.equal(await exists(join(dir, NEW)), false);
  });
});
