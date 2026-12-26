// The first real build, played through the real `acp` process with fake AI tools: a new, empty project and a small word counter for a person.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TEST_MS, approve, go, repo, say, startAgent } from "./client-kit.test.ts";

test("a new project: the final message says in plain words what was made, where, how to try it and that its tests passed", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ fresh: true });
  try {
    const dir = await repo();
    const id = await h.open(dir);
    await say(h, id, "a small command line tool that counts the words in a text file and prints the total");
    const gate = (await go(h, id)).text;
    assert.match(gate, /KStack will run on this computer:[^\n]*python3? -m unittest/);
    const end = (await approve(h, id)).text;
    const message = end.slice(end.indexOf("## Finished"));
    if (process.env["KSTACK_SHOW"] !== undefined) await writeFile(process.env["KSTACK_SHOW"], end);

    assert.ok(message.startsWith("## Finished"), end);
    assert.ok(message.includes(dir), "where it is");
    assert.match(message, /python3 wordcount\.py notes\.txt/, "the example of the README");
    assert.match(message, /a file of your own in place of `notes\.txt`/, "that file is not there");
    assert.match(message, /tests passed/i);
    // The run id is part of the path of the run's folder; it is the one id that may stand there.
    assert.doesNotMatch(message.replaceAll(/runs\/[0-9a-f-]{36}/g, "runs/RUN"), /[0-9a-f]{12}|sha256|D3_BUILD|FINISHED OK|Harnessify/, "no ids, hashes or internal marks");
    assert.doesNotMatch(message, /password|credential|still open|technical problem/i, "nothing needs the person");

    const [run] = await readdir(join(dir, "runs"));
    const summary = await readFile(join(dir, "runs", run as string, "summary.md"), "utf8");
    assert.match(summary, /^# What KStack built/);
    assert.match(summary, /Not repaired because it is unlikely[^\n]*closes standard error/);
    assert.ok(message.includes("summary.md"), "the file with the rest is named");
    assert.ok(!existsSync(join(dir, "BUILD_COMPLETE.md")), "KStack's own marker is not left in the person's project");
    assert.ok(existsSync(join(dir, "runs", run as string, "BUILD_COMPLETE.md")), "it is kept with the run's files");
  } finally {
    await h.stop();
  }
});

for (const [fresh, expected] of [["no tests", /^## Finished[\s\S]*\*\*KStack cannot say that its tests pass\*\* \(the test command ran, but its output shows no test that ran\)/], ["failing", /^## Stopped before the end\n\nThe project's tests did not pass for a finished stage/],
  ["skipped", /^## Finished[\s\S]*The tests that ran passed: [^\n]*\*\*2 tests were skipped\*\*, so what they check is not tested/],
  ["no pytest", /^## Finished[\s\S]*\*\*KStack cannot say that its tests pass\*\* \(`pytest`, which the test command needs, is not installed on this computer\)/]] as const) {
  test(`a new project whose test file is of the kind "${fresh}" is not called tested`, { timeout: TEST_MS }, async () => {
    const h = await startAgent({ fresh });
    try {
      const id = await h.open(await repo());
      await say(h, id, "a small command line tool that counts the words in a text file and prints the total");
      await go(h, id);
      const end = (await approve(h, id)).text;
      const message = end.slice(end.search(/^## (?:Finished|Stopped)/m));
      if (process.env["KSTACK_SHOW"] !== undefined) await writeFile(`${process.env["KSTACK_SHOW"]}-${fresh.replace(" ", "-")}`, end);
      assert.match(message, expected);
      assert.doesNotMatch(message, /tests passed/i);
      if (fresh === "skipped") assert.match(end, /Tests after phase 1: passed, 2 skipped\./);
      if (fresh === "no pytest") assert.doesNotMatch(end, /fail|did not pass|Stopped/i);
    } finally {
      await h.stop();
    }
  });
}

test("a known limit written down as an expected failure does not stop the build, and the tests are said to pass", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ fresh: "expected failure" });
  try {
    const id = await h.open(await repo());
    await say(h, id, "a small command line tool that counts the words in a text file and prints the total");
    await go(h, id);
    assert.match((await approve(h, id)).text, /## Finished[\s\S]*Its tests passed/);
  } finally {
    await h.stop();
  }
});
