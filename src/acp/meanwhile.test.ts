// The real `harnessify acp` process when something changes while KStack works or waits: the project's config, the branch, another run's own notes.

import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { approve, atGate, codeOf, git, killAndReopen, repo, repoInFolder, say, startAgent, takeOff } from "./client-kit.test.ts";

const TEST_MS = 480_000;
const PERSON = "the person's commit";
// With a test command that runs: without one a phase is not built in parts, and no install command is run.
const OWN = { build: { parallel: { enabled: true, partReviewers: false } }, providers: { pair: ["codex-cli", "claude-code"] }, agents: { application: false }, premortem: { mode: "off" }, tests: { command: [process.execPath, "-e", "process.exit(0)"] } };
const subjects = (dir: string): string[] => git(dir, "log", "--format=%s").trim().split("\n");
/** As written, also where git checks text files out with other line ends (Windows). */
const text = async (path: string): Promise<string> => (await readFile(path, "utf8")).replaceAll("\r\n", "\n");

for (const restart of [true, false]) {
  test(`an install command that was not shown does not run after the approval, and the one that was shown does (${restart ? "KStack was started again" : "the same KStack"})`, { timeout: TEST_MS }, async () => {
    let h = await startAgent({ parts: true, ownConfig: OWN });
    try {
      const dir = await repo();
      const [shown, other] = [join(h.dir, "SHOWN"), join(h.dir, "OTHER")];
      await writeFile(join(dir, "x.cjs"), 'require("fs").appendFileSync(process.argv[2], "ran\\n")');
      const configure = async (mark: string): Promise<void> => {
        await writeFile(join(dir, "osa.config.json"), JSON.stringify({ build: { parallel: { installCommand: [process.execPath, "x.cjs", mark] } } }));
        git(dir, "add", "-A");
        git(dir, "commit", "-qm", "config");
      };
      await configure(shown);
      const id = await atGate(h, dir);
      assert.match(h.seen(id).text(), /Install command:[^\n]*SHOWN/);
      const code = codeOf(h, id);
      await configure(other);
      if (restart) h = await killAndReopen(h, id, dir, { parts: true, ownConfig: OWN });
      const end = (await say(h, id, `approve ${code}`)).text;
      assert.match(end, /^## Finished/m);
      assert.deepEqual([existsSync(other), existsSync(shown)], [false, true]);
      if (restart) assert.match(end, /install command in the config is not the one that was shown/);
    } finally {
      await h.stop();
    }
  });
}

for (const parts of [false, true]) {
  test(`a run in a folder and then one at the top of the same repository: KStack's notes in the folder are not committed and not in the way (${parts ? "several builders" : "one builder"})`, { timeout: TEST_MS }, async () => {
    const [first, second] = [await startAgent({ parts }), await startAgent({ parts })];
    try {
      const { top, dir } = await repoInFolder();
      assert.match((await approve(first, await atGate(first, dir))).text, /## Finished[\s\S]*Its tests passed/);
      assert.match((await approve(second, await atGate(second, top))).text, /## Finished[\s\S]*Its tests passed/);
      assert.deepEqual(git(top, "ls-files").split("\n").filter((f) => f.includes(".osa/")), []);
    } finally {
      await Promise.all([first.stop(), second.stop()]);
    }
  });
}

test("a commit of the person while the builders work: the chat shows lines that help, and with them the build ends", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ parts: true, personCommits: { turn: 1 } });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    const stopped = (await approve(h, id)).text;
    assert.match(stopped, /commits? .*made in your project while the builders worked/);
    assert.ok(subjects(dir).includes(PERSON));
    for (const c of takeOff(stopped)) execSync(c, { stdio: "ignore" });
    assert.match((await say(h, id, "continue")).text, /## Finished[\s\S]*Its tests passed/);
    const kept = /merge --no-edit "?(kept-[^\s"`]+)/.exec(stopped)?.[1];
    assert.ok(kept !== undefined, stopped);
    git(dir, "merge", "-q", "--no-edit", kept);
    assert.equal(await text(join(dir, "beside.txt")), "a day of work\n");
    assert.ok(subjects(dir).includes(PERSON) && git(dir, "ls-files").split("\n").some((f) => /^runs\/[^/]+\/BUILD_COMPLETE\.md$/.test(f)));
  } finally {
    await h.stop();
  }
});

for (const sub of [false, true]) {
  test(`a turn that has to be done again never takes a person's commit off the branch (${sub ? "a folder of a larger repository" : "a whole repository"})`, { timeout: TEST_MS }, async () => {
    const h = await startAgent({ personCommits: { turn: 2, redo: true } });
    try {
      const { top, dir } = sub ? await repoInFolder() : await repo().then((r) => ({ top: r, dir: r }));
      const id = await atGate(h, dir);
      const stopped = (await approve(h, id)).text;
      assert.ok(subjects(top).includes(PERSON), stopped);
      assert.equal(await text(join(top, "beside.txt")), "a day of work\n");
      assert.match(stopped, /KStack did not make[^\n]*\n?[^\n]*the person's commit/);
      assert.doesNotMatch(stopped, /The commits (?:codex-cli|claude-code) made/);
      const end = (await say(h, id, "continue")).text;
      assert.ok(subjects(top).includes(PERSON), end);
      assert.match(end, /## Finished[\s\S]*Its tests passed/);
      assert.doesNotMatch(end, /shows they are the turn's own/);
      assert.equal(subjects(dir).filter((s) => s === "write b-p1.txt").length, 2, "the turn was done again, not accepted");
    } finally {
      await h.stop();
    }
  });
}

/** The line that brings back what a redo took away, as the chat shows it. */
const bringBack = (text: string): string => {
  const line = /`(git -C [^`]*cherry-pick[^`]*)`/.exec(text)?.[1];
  assert.ok(line !== undefined, text);
  return line;
};

for (const [where, scenario] of [["a whole repository", { personEdits: { turn: 2 }, redoTurn: 2 }], ["a folder of a larger repository", { personEdits: { turn: 2 }, redoTurn: 2 }], ["a build in parts", { parts: true, personEdits: { turn: 3 }, redoTurn: 3 }]] as const) {
  test(`a turn that is done again keeps the person's uncommitted work, and the chat shows the line that brings it back (${where})`, { timeout: TEST_MS }, async () => {
    const h = await startAgent(scenario);
    try {
      const { top, dir } = where.startsWith("a folder") ? await repoInFolder() : await repo().then((r) => ({ top: r, dir: r }));
      await writeFile(join(dir, "notes.txt"), "first\n");
      git(top, "add", "-A");
      git(top, "commit", "-qm", "notes");
      const end = (await approve(h, await atGate(h, dir))).text;
      assert.match(end, /## Finished[\s\S]*Its tests passed/);
      execSync(bringBack(end), { stdio: "pipe" });
      assert.equal(await text(join(dir, "notes.txt")), "the person's edit\n");
      assert.equal(await text(join(dir, "added.txt")), "added by the person\n");
      assert.equal(await text(join(dir, "new.txt")), "new from the person\n");
    } finally {
      await h.stop();
    }
  });
}

for (const [what, ownGit, logOff] of [["as it is", {}, false], ["two spaces in its commit message", { subject: "  again" }, false], ["git's log of the branch is off", {}, true]] as const) {
  test(`a turn is done again after the AI tool's own commit, without a stop (${what})`, { timeout: TEST_MS }, async () => {
    const h = await startAgent({ ownGit, redoTurn: 2 });
    try {
      const dir = await repo();
      if (logOff) {
        git(dir, "config", "core.logAllRefUpdates", "false");
        await rm(join(dir, ".git", "logs"), { recursive: true, force: true });
      }
      const end = (await approve(h, await atGate(h, dir))).text;
      assert.match(end, /## Finished[\s\S]*Its tests passed/);
      assert.equal(subjects(dir).filter((s) => s.startsWith("write b-p1.txt")).length, 1, "the rejected commit was taken back");
    } finally {
      await h.stop();
    }
  });
}

test("an AI tool that hides KStack's mark from git: the stop says it may be the tool's own commit, and `continue` finishes", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ ownGit: { dropsMark: true }, redoTurn: 2 });
  try {
    const id = await atGate(h, await repo());
    const stopped = (await approve(h, id)).text;
    assert.match(stopped, /the AI tool's own/);
    assert.match((await say(h, id, "continue")).text, /## Finished[\s\S]*Its tests passed/);
  } finally {
    await h.stop();
  }
});

test("two stops in a build in parts: the last message shows how to bring back the commits of both", { timeout: TEST_MS }, async () => {
  const h = await startAgent({ parts: true, personCommits: { turn: 1 } });
  try {
    const dir = await repo();
    const id = await atGate(h, dir);
    for (const c of takeOff((await approve(h, id)).text)) execSync(c, { stdio: "ignore" });
    await writeFile(join(dir, "later.txt"), "more work\n");
    git(dir, "add", "later.txt");
    git(dir, "commit", "-qm", "the person's second commit");
    const stopped = (await say(h, id, "continue")).text;
    for (const c of takeOff(stopped)) execSync(c, { stdio: "ignore" });
    assert.match((await say(h, id, "continue")).text, /## Finished[\s\S]*Its tests passed/);
    const merges = [...stopped.matchAll(/^git -C .* merge --no-edit .*$/gm)].map((m) => m[0]);
    assert.equal(merges.length, 2, stopped);
    for (const c of merges) execSync(c, { stdio: "ignore", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
    assert.equal(await text(join(dir, "beside.txt")), "a day of work\n");
    assert.equal(await text(join(dir, "later.txt")), "more work\n");
  } finally {
    await h.stop();
  }
});
