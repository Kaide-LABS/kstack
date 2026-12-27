import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventSink } from "../osa/events.ts";
import { readOwnCommits, recordOwnCommit, ownCommitsPath } from "../verify/own-commits.ts";
import { appendLine, writeDurably } from "./durable-write.ts";

test("a line after half a line, which a killed process left, begins on a line of its own", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-line-"));
  try {
    const path = join(dir, "new", "list.jsonl");
    await appendLine(path, "one");
    await appendLine(path, "two");
    assert.equal(await readFile(path, "utf8"), "one\ntwo\n");
    await writeFile(path, "one\ntw");
    await appendLine(path, "three");
    assert.equal(await readFile(path, "utf8"), "one\ntw\nthree\n");

    await recordOwnCommit(dir, "a".repeat(40));
    await writeFile(ownCommitsPath(dir), (await readFile(ownCommitsPath(dir), "utf8")) + '{"oid":"bbb');
    await recordOwnCommit(dir, "c".repeat(40));
    assert.deepEqual([...(await readOwnCommits(dir))], ["a".repeat(40), "c".repeat(40)]);

    const sink = new FileEventSink(dir, "00000000-0000-4000-8000-000000000000");
    await sink.emit("build_started");
    await writeFile(sink.path, (await readFile(sink.path, "utf8")) + '{"schema_ver');
    await sink.emit("build_resume_refused");
    assert.equal((JSON.parse((await readFile(sink.path, "utf8")).trim().split("\n").at(-1) ?? "") as { event: string }).event, "build_resume_refused");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file is put in place whole: until it is, the old one is there, and what cannot be put in place leaves nothing behind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-whole-"));
  try {
    const path = join(dir, "record.json");
    await writeDurably(path, "old");
    const seen: string[] = [];
    await assert.rejects(writeDurably(path, Buffer.from("new"), { retry: false, rename: async (from) => { seen.push(await readFile(from, "utf8"), await readFile(path, "utf8")); throw new Error("killed"); } }), /killed/);
    assert.deepEqual(seen, ["new", "old"]);
    assert.deepEqual(await readdir(dir), ["record.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
