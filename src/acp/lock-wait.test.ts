// After a restart of the computer a left-over lock makes the build wait for half a minute. The chat says so once (docs/osa/FIRST_BUILD_NOTES.md).

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { test } from "node:test";
import { runLockPath } from "../util/paths.ts";
import { approve, atGate, repo, startAgent } from "./client-kit.test.ts";

test("a lock from before a restart: the chat says once, in plain words, why nothing happens, and then the build goes on by itself", { timeout: 240_000 }, async () => {
  const h = await startAgent();
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const lock = runLockPath(dir);
    await mkdir(dirname(lock), { recursive: true });
    await writeFile(lock, JSON.stringify({ pid: process.pid, runId: "r", host: hostname(), acquiredAt: "2020-01-01T00:00:00.000Z", bootId: "another-start", uptime: 1e12 }));
    const text = (await approve(h, id)).text;
    assert.equal(text.split("left a lock behind").length, 2, text);
    assert.match(text, /This can take half a minute[^\n]*Then it goes on by itself; you do not have to do anything\./);
    assert.ok(text.indexOf("left a lock behind") < text.indexOf("## Finished"), text);
  } finally {
    await h.stop();
  }
});

test("without a left-over lock nothing is said about one", { timeout: 240_000 }, async () => {
  const h = await startAgent();
  try {
    const text = (await approve(h, await atGate(h, await repo()))).text;
    assert.match(text, /## Finished/);
    assert.doesNotMatch(text, /\block\b/);
  } finally {
    await h.stop();
  }
});
