// writeAtomic saves through a temporary file and a rename, and the rename is retried when Windows says the target is in use. Linux never
// raises that error, so the rename is injected here: the first tries throw EPERM, an unrelated error is not retried, and a rename that never
// works leaves the old file and no temporary file behind.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeAtomic } from "./results.ts";

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bench-atomic-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function errno(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: scripted`), { code });
}

const noSleep = (): Promise<void> => Promise.resolve();

test("writeAtomic: a rename that fails twice with EPERM is retried and the file is written", async () => {
  await withDir(async (dir) => {
    const target = join(dir, "results.json");
    let calls = 0;
    const sleeps: number[] = [];
    await writeAtomic(target, "new", {
      rename: async (from, to) => {
        calls += 1;
        if (calls <= 2) throw errno("EPERM");
        await rename(from, to);
      },
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [25, 50]);
    assert.equal(await readFile(target, "utf8"), "new");
    assert.deepEqual(await readdir(dir), ["results.json"], "no temporary file is left");
  });
});

test("writeAtomic: an error that is not a busy file (ENOENT) is not retried, and the temporary file is removed", async () => {
  await withDir(async (dir) => {
    const target = join(dir, "results.json");
    await writeFile(target, "old");
    let calls = 0;
    await assert.rejects(
      writeAtomic(target, "new", {
        rename: () => {
          calls += 1;
          return Promise.reject(errno("ENOENT"));
        },
        sleep: noSleep,
      }),
      { code: "ENOENT" },
    );
    assert.equal(calls, 1);
    assert.equal(await readFile(target, "utf8"), "old");
    assert.deepEqual(await readdir(dir), ["results.json"]);
  });
});

test("writeAtomic: when every attempt fails the last error is thrown, the old file is untouched and the temporary file is removed", async () => {
  await withDir(async (dir) => {
    const target = join(dir, "results.json");
    await writeFile(target, "old");
    let calls = 0;
    await assert.rejects(
      writeAtomic(target, "new", {
        attempts: 4,
        rename: () => {
          calls += 1;
          return Promise.reject(errno("EBUSY"));
        },
        sleep: noSleep,
      }),
      { code: "EBUSY" },
    );
    assert.equal(calls, 4);
    assert.equal(await readFile(target, "utf8"), "old");
    assert.deepEqual(await readdir(dir), ["results.json"], "the temporary file was removed");
  });
});
