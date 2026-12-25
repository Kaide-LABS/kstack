// Single situations a person can get into, each followed by what KStack or ACP.md tells them to do. Usage: node 03-ways-out.ts [case ...]
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { alive, atGate, built, codeOf, git, hangingPids, paid, repo, resume, runsOf, say, short, sleep, startAgent, until } from "./kit.ts";
import type { Harness } from "./kit.ts";

const out: string[] = [];
const killAll = (pids: number[]): void => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } };
const cases: Record<string, (say_: (a: string, b: unknown) => void) => Promise<void>> = {
  // KStack ends (or is killed) just after the build finished and before the chat was told.
  finishedUnseen: async (p) => {
    let h = await startAgent(); const dir = await repo(), id = await atGate(h, dir), run = (await runsOf(dir))[0] as string;
    void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined);
    const result = join(dir, ".osa", "runs", run, "mcp-result.json");
    while (!existsSync(result) || (await readFile(result, "utf8")) === "") await sleep(2);
    h.child.kill("SIGKILL"); await h.exited;
    p("the chat had shown the result", /FINISHED/.test(h.seen(id).text()));
    h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
    p("the build is there", built(dir));
    for (const m of ["continue", "is it done?"]) p(`reply to ${m}`, short((await say(h, id, m)).text, 300));
    await h.stop();
  },
  // A spec waits; the app is closed normally. The folder lock stays, with the number of a process that is gone. After a restart of the computer that number can belong to any program.
  lockNumberUsedAgain: async (p) => {
    let h = await startAgent(); const dir = await repo(), id = await atGate(h, dir), code = codeOf(h, id);
    await h.stop();
    const lock = join(dir, ".osa", "acp", "folder.lock");
    p("lock left after a normal close with a spec waiting", existsSync(lock));
    const other = spawn("sleep", ["300"], { stdio: "ignore" });
    const l = JSON.parse(await readFile(lock, "utf8")) as Record<string, unknown>;
    p("  its host is this one", l["host"] === hostname());
    await writeFile(lock, JSON.stringify({ ...l, pid: other.pid }));
    h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
    p("approve", short((await say(h, id, `approve ${code}`)).text, 400));
    p("  built", built(dir));
    p("reject", short((await say(h, id, "reject")).text, 250));
    p("continue", short((await say(h, id, "continue")).text, 250));
    const id2 = await h.open(dir); await say(h, id2, "a new request in a new chat");
    const go = /`(go [0-9a-f]{4})`/.exec(h.seen(id2).text())?.[1] as string;
    p("go in a new chat of the folder", short((await say(h, id2, go)).text, 250));
    other.kill("SIGKILL"); await sleep(100);
    p("the other program ends, continue", short((await say(h, id, "continue")).text, 100));
    await h.stop();
  },
  lockAfterCloseInBuild: async (p) => {
    const h = await startAgent({ hang: "turn" }); const dir = await repo(), id = await atGate(h, dir);
    void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); const pids = await hangingPids(h.dir);
    await h.stop(); await sleep(300);
    p("lock left after a normal close during a build", existsSync(join(dir, ".osa", "acp", "folder.lock")));
    p("AI processes left", pids.filter(alive).length);
  },
  // Several builders, killed by force when one had committed. ACP.md: take the commits off the project (git reset --hard HEAD~1).
  partsKilledAfterCommit: async (p) => {
    for (const where of ["the project (as ACP.md says)", "the part's own folder"]) {
      let h: Harness = await startAgent({ parts: true, hang: "turn-once", commitFirst: true }); const dir = await repo(), id = await atGate(h, dir);
      void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); const pids = await hangingPids(h.dir);
      await until("the parts are there", () => existsSync(join(h.dir, "parts")));
      await sleep(1500);
      h.child.kill("SIGKILL"); await h.exited; killAll(pids);
      h = await startAgent({ parts: true }, { dir: h.dir }); await resume(h, id, dir);
      const t = (await say(h, id, "continue")).text;
      p("continue after the kill", /FINISHED OK/.test(t) ? "FINISHED" : short(t, 1100));
      const part = /worktree (\S+) \(branch/.exec(t)?.[1];
      p(`  now git reset --hard HEAD~1 in ${where}; last commit there`, git(part === undefined || where.startsWith("the project") ? dir : part, "log", "-1", "--format=%s").trim());
      git(part === undefined || where.startsWith("the project") ? dir : part, "reset", "--hard", "HEAD~1");
      p("  continue", short((await say(h, id, "continue")).text.replace(/^[\s\S]*First problem:/, "First problem:"), 500));
      p("  finished", built(dir) && /FINISHED OK/.test(h.seen(id).text()));
      p("  paid", JSON.stringify(await paid(h)));
      await h.stop();
    }
  },
  // One builder, killed by force just after its commit, while the person has unsaved-to-git edits of their own. ACP.md: `git reset --hard HEAD~1`.
  oneKilledAfterCommit: async (p) => {
    let h: Harness = await startAgent({ hang: "turn-once", commitFirst: true }); const dir = await repo();
    await writeFile(join(dir, "mine.md"), "first\n"); git(dir, "add", "mine.md"); git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "mine");
    const id = await atGate(h, dir);
    void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); const pids = await hangingPids(h.dir); await sleep(300);
    h.child.kill("SIGKILL"); await h.exited; killAll(pids);
    await writeFile(join(dir, "mine.md"), "first\nmy own edit\n");
    h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
    const t = (await say(h, id, "continue")).text;
    p("continue after the kill: finished", /FINISHED OK/.test(t));
    p("  the ways out it names", (t.match(/[^\n]*(?:osa_build|git reset|harnessify resume|Reply `)[^\n]*/g) ?? []).map((x) => short(x, 330)).join("\n     "));
    p("  uncommitted edit still there", (await readFile(join(dir, "mine.md"), "utf8")).includes("my own edit"));
    git(dir, "reset", "--hard", "HEAD~1");
    p("after ACP.md's git reset --hard HEAD~1: the edit is there", (await readFile(join(dir, "mine.md"), "utf8")).includes("my own edit"));
    p("  continue: finished", /FINISHED OK/.test((await say(h, id, "continue")).text));
    await h.stop();
  },
};
const want = process.argv.slice(2);
await Promise.all(Object.entries(cases).filter(([k]) => want.length === 0 || want.includes(k)).map(async ([k, f]) => {
  const mine: string[] = [`\n== ${k}`];
  await f((a, b) => void mine.push(`${a.padEnd(66)} ${String(b)}`)).catch((e: unknown) => void mine.push(`THE SCRIPT ITSELF FAILED ${e instanceof Error ? e.stack : String(e)}`));
  out.push(mine.join("\n")); console.log(mine.join("\n"));
}));
process.exit(0);
