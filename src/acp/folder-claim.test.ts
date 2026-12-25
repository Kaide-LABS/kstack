import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimFolder, folderClaimDir } from "./folder-claim.ts";

const MODULE = new URL("./folder-claim.ts", import.meta.url).href;
const folder = (): Promise<string> => mkdtemp(join(tmpdir(), "kstack-claim-"));
/** A claim as a KStack that was killed leaves it. */
async function leftBehind(cwd: string, pid: number): Promise<void> {
  await mkdir(folderClaimDir(cwd), { recursive: true });
  await writeFile(join(folderClaimDir(cwd), "owner.1.json"), JSON.stringify({ pid, host: hostname(), process: "another", since: "2026-01-01T00:00:00.000Z" }));
}
/** The number of a process that has ended. */
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  return child.pid as number;
}

test("a process number that another program uses now does not hold the folder", async () => {
  const cwd = await folder();
  await leftBehind(cwd, process.ppid);
  const claim = await claimFolder(cwd, 4);
  assert.ok(claim !== null);
  await claim.release();
});

test("chats of one process share the folder, and it is free when the last one gives it back", async () => {
  const cwd = await folder();
  const [a, b] = await Promise.all([claimFolder(cwd), claimFolder(cwd)]);
  assert.ok(a !== null && b !== null);
  await a.release();
  await a.release();
  assert.ok(!existsSync(join(folderClaimDir(cwd), "owner.2.json")), "one claim was made for both");
  const c = await claimFolder(cwd);
  assert.ok(c !== null && !existsSync(join(folderClaimDir(cwd), "owner.2.json")), "still the same one");
  await Promise.all([b.release(), c.release()]);
  const d = await claimFolder(cwd);
  assert.ok(d !== null && existsSync(join(folderClaimDir(cwd), "owner.2.json")), "given back, so it is claimed anew");
  await d.release();
});

test("a folder that another process took meanwhile is no longer this one's, also for a new claim", async () => {
  const cwd = await folder();
  const mine = await claimFolder(cwd);
  assert.ok(mine !== null);
  // As another process does after this one was silent for too long. It works: it touches its file.
  const theirs = join(folderClaimDir(cwd), "owner.2.json");
  await writeFile(theirs, JSON.stringify({ pid: process.ppid, host: hostname(), process: "another", since: "2026-01-01T00:00:00.000Z" }));
  const beat = setInterval(() => void utimes(theirs, new Date(), new Date()), 50);
  try {
    assert.equal(await claimFolder(cwd), null);
    assert.ok(mine.lost.aborted);
  } finally {
    clearInterval(beat);
  }
});

test("a folder that cannot be written is refused at once, also with a leftover claim in it", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs a folder this user may not write" : false }, async () => {
  const cwd = await folder();
  await leftBehind(cwd, process.ppid);
  await chmod(folderClaimDir(cwd), 0o555);
  const from = Date.now();
  await assert.rejects(claimFolder(cwd), /EACCES|EROFS/);
  assert.ok(Date.now() - from < 10_000, "the leftover claim is not watched for half a minute first");
  await chmod(folderClaimDir(cwd), 0o755);
});

test("of processes that find a leftover claim at the same moment, exactly one gets the folder", { timeout: 120_000 }, async (t) => {
  const pid = await deadPid();
  const folders = await Promise.all(Array.from({ length: 40 }, folder));
  await Promise.all(folders.map((f) => leftBehind(f, pid)));
  const code = `const { claimFolder } = await import(${JSON.stringify(MODULE)}); const folders = ${JSON.stringify(folders)};
    console.log("ready"); await new Promise((r) => process.stdin.once("data", r));
    const got = await Promise.all(folders.map(async (f, i) => ((await claimFolder(f)) === null ? [] : [i])));
    console.log("got " + JSON.stringify(got.flat())); setInterval(() => {}, 1000);`;
  const children = Array.from({ length: 3 }, () => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    let text = "";
    child.stdout.on("data", (d: Buffer) => (text += d.toString()));
    return { child, said: async (what: RegExp): Promise<RegExpExecArray> => {
      for (let m = what.exec(text); ; m = what.exec(text)) {
        if (m !== null) return m;
        await new Promise((r) => setTimeout(r, 20));
      }
    } };
  });
  await Promise.all(children.map((c) => c.said(/ready/)));
  for (const c of children) c.child.stdin.write("go\n");
  const got = (await Promise.all(children.map((c) => c.said(/got (\[.*\])\n/)))).flatMap((m) => JSON.parse(m[1] as string) as number[]);
  assert.deepEqual(got.sort((a, b) => a - b), folders.map((_, i) => i), "every folder once");
});
