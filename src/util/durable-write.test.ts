import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEventSink } from "../osa/events.ts";
import { readOwnCommits, recordOwnCommit, ownCommitsPath } from "../verify/own-commits.ts";
import { appendLine, writeDurably, writeDurablyOrInPlace } from "./durable-write.ts";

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

test("a record that another program keeps open and lets nobody rename is written all the same; any other refusal is told", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-held-"));
  try {
    const path = join(dir, "record.json");
    await writeFile(path, "old, and longer than the new one");
    const refused = (code: string) => ({ retry: true, sleep: () => Promise.resolve(), rename: () => Promise.reject(Object.assign(new Error(code), { code })) });
    await writeDurablyOrInPlace(path, "new", refused("EPERM"));
    assert.equal(await readFile(path, "utf8"), "new");
    await assert.rejects(writeDurablyOrInPlace(path, "newer", refused("ENOSPC")), /ENOSPC/);
    assert.equal(await readFile(path, "utf8"), "new");
    assert.deepEqual(await readdir(dir), ["record.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Windows: a hand-over record that a program has open for reading, writable for others but not to be renamed, is still written", { skip: process.platform !== "win32" && "only Windows refuses it", timeout: 120_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-open-"));
  const path = join(dir, "record.json");
  await writeFile(path, "old");
  const holder = spawn("powershell.exe", ["-NoProfile", "-Command", `$f = [IO.File]::Open('${path}', 'Open', 'Read', 'ReadWrite'); Write-Output 'open'; Start-Sleep -Seconds 90; $f.Close()`], { stdio: ["ignore", "pipe", "ignore"] });
  try {
    await once(holder.stdout, "data");
    const fast = { sleep: () => Promise.resolve() };
    await assert.rejects(writeDurably(path, "new", fast), "the file is really held");
    await writeDurablyOrInPlace(path, "new", fast);
    assert.equal(await readFile(path, "utf8"), "new");
  } finally {
    holder.kill();
    await once(holder, "close");
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
