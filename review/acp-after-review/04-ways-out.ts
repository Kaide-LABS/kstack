// Whole chats with the real `harnessify acp` process, each followed by exactly what the chat says. Usage: node 04-ways-out.ts [case ...]
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { atGate, blocks, built, codeOf, git, go, hangingPids, line, paid, repo, resume, runsOf, say, short, sleep, startAgent } from "./kit.ts";
import type { Harness } from "./kit.ts";
type Put = (a: string, b: unknown) => void;
const commit = (d: string, m: string): void => { git(d, "add", "-A"); git(d, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", m); };
const killAll = (pids: number[]): void => { for (const p of pids) try { process.kill(p, "SIGKILL"); } catch { /* gone */ } };
async function stash(p: Put, ignore: boolean): Promise<void> {
  const h = await startAgent({ parts: true }); const dir = await repo();
  await writeFile(join(dir, "mine.md"), "first\n"); if (ignore) await writeFile(join(dir, ".gitignore"), ".osa/\n"); commit(dir, "mine");
  const id = await atGate(h, dir);
  await writeFile(join(dir, "mine.md"), "first\nmy edit\n"); await writeFile(join(dir, "new.md"), "my new file\n");
  let t = (await say(h, id, `approve ${codeOf(h, id)}`)).text;
  for (let i = 1; i <= 3 && !/FINISHED OK/.test(t); i++) {
    const l = blocks(t).find((b) => b.includes(" stash push "));
    p(`the chat, time ${i}`, l === undefined ? short(t, 700) : "names the stash line"); if (l === undefined) break;
    p("  the stash line", line(l)); p("  not committed after it", git(dir, "status", "--porcelain").trim().replace(/\n/g, "; ") || "nothing");
    t = (await say(h, id, "continue")).text;
  }
  p("finished", /FINISHED OK/.test(t) && built(dir)); p("stashes", git(dir, "stash", "list").split("\n").length - 1);
  p("stash pop", line(`git -C "${dir}" stash pop`)); p("  my edit", JSON.stringify(await readFile(join(dir, "mine.md"), "utf8"))); p("  my new file", existsSync(join(dir, "new.md")));
  await h.stop();
}
const cases: Record<string, (p: Put) => Promise<void>> = {
  stashPlain: (p) => stash(p, false),
  stashWithOsaIgnored: (p) => stash(p, true),
  // The builder's commit also stops tracking a settings file (as a tidy AI tool does with a file of passwords). The person then edits their file.
  keepOverIgnored: async (p) => {
    let h: Harness = await startAgent({ hang: "turn-once", commitFirst: true }); const dir = await repo();
    await writeFile(join(dir, "local.cfg"), "old\n"); commit(dir, "settings");
    const id = await atGate(h, dir);
    const hook = join(dir, ".git", "hooks", "pre-commit"); await mkdir(join(dir, ".git", "hooks"), { recursive: true });
    await writeFile(hook, "#!/bin/sh\ngit ls-files --error-unmatch local.cfg >/dev/null 2>&1 && git diff --cached --name-only | grep -q p1.txt && { git rm -q --cached local.cfg; echo local.cfg >> .gitignore; git add .gitignore; }\nexit 0\n"); await chmod(hook, 0o755);
    void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined); const pids = await hangingPids(h.dir); await sleep(300);
    h.child.kill("SIGKILL"); await h.exited; killAll(pids);
    await writeFile(join(dir, "local.cfg"), "my own new settings\n");
    h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
    const t = (await say(h, id, "continue")).text, off = (blocks(t).find((b) => b.includes("reset --keep")) ?? "").split("\n");
    p("the builder's commit", git(dir, "show", "--stat", "--format=%s", "HEAD").replace(/\n/g, "; "));
    for (const c of off) p(`  ${c.replace(dir, "D").slice(0, 60)}`, line(c));
    p("my file is now", JSON.stringify(await readFile(join(dir, "local.cfg"), "utf8")));
    p("my text is somewhere in git", git(dir, "log", "--all", "-S", "my own new settings", "--format=%h") !== ""); 
    p("the chat had promised", /Changes of your own that are not committed stay/.test(t));
    await h.stop();
  },
  // A light build stops at a risky file, and KStack is killed before the chat was told.
  riskStopUnseen: async (p) => {
    let h = await startAgent({ light: true }); const dir = await repo(), id = await atGate(h, dir), run = (await runsOf(dir))[0] as string;
    void h.send(id, `approve ${codeOf(h, id)}`).catch(() => undefined);
    const result = join(dir, ".osa", "runs", run, "mcp-result.json");
    while (!existsSync(result) || (await readFile(result, "utf8")) === "") await sleep(2);
    h.child.kill("SIGKILL"); await h.exited; p("shown before the kill", /## Stopped/.test(h.seen(id).text()));
    h = await startAgent({ light: true }, { dir: h.dir }); await resume(h, id, dir);
    for (let i = 1; i <= 4; i++) { const t = (await say(h, id, "continue")).text; p(`continue ${i}`, short(t.replace(/[\s\S]*(First problem)/, "$1"), 420)); if (/FINISHED OK/.test(t)) break; }
    await h.stop();
  },
  // A password that is, or begins with, a word the redactor now lets through, in a file the builder writes.
  passwordInTheChat: async (p) => {
    for (const secret of ["DB_PASSWORD=shared horse battery staple", "DB_PASSWORD=random", "DB_PASSWORD=hunter22xyz"]) {
      const h = await startAgent({ fileText: secret }); const dir = await repo(), id = await atGate(h, dir); await say(h, id, `approve ${codeOf(h, id)}`);
      p(secret, h.stdout().includes(secret) ? "SENT TO THE APP AS IT IS" : `taken out (${/\w*\[redacted:[^\]]*\][^"\\]*/.exec(h.stdout())?.[0] ?? ""})`); await h.stop();
    }
  },
  // Something was taken out of a risk, and out of the plan: what the chat says, followed.
  hiddenRisk: async (p) => {
    const h = await startAgent({ risky: true, risk: "password=all-data-is-deleted" }); const dir = await repo(), id = await atGate(h, dir), t = h.seen(id).text();
    p("a code for the spec", /approve [0-9a-f]{4}/.test(t)); p("reject", short((await say(h, id, "reject")).text, 160));
    p("a new request then gets", short((await say(h, id, "make a word counter, and write that point out in plain words")).text, 60)); p("paid", JSON.stringify(await paid(h))); await h.stop();
    const h2 = await startAgent({ goal: "Uses token=deletes-everything-now" }); const id2 = await h2.open(await repo());
    p("plan: a code", /`go [0-9a-f]{4}`/.test((await say(h2, id2, "make me a word counter")).text)); p("  go", short((await say(h2, id2, "go")).text, 160)); p("  in plain words please", short((await say(h2, id2, "write the point that was taken out in plain words")).text, 60)); p("  cancel", short((await say(h2, id2, "cancel")).text, 60)); await h2.stop();
  },
};
void go;
const want = process.argv.slice(2);
for (const [k, f] of Object.entries(cases)) if (want.length === 0 || want.includes(k)) {
  const mine = [`== ${k}`]; await f((a, b) => void mine.push(`${a.padEnd(62)} ${String(b)}`)).catch((e: unknown) => void mine.push(`THE SCRIPT ITSELF FAILED ${e instanceof Error ? e.stack : String(e)}`)); console.log(mine.join("\n"));
}
process.exit(0);
