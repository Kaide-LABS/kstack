import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workingTreeChanges } from "../verify/git.ts";
import { endOfRun, forChat, shellWord, wayOutOf } from "./chat-text.ts";

const ID = "0123456789abcdef0123456789abcdef01234567";
const RUN = "00000000-0000-4000-8000-000000000001";

test("what exists only in a terminal or for MCP is not named; what the person must know is kept", () => {
  assert.equal(forChat("No AI model answered: correct the problem, then run `harnessify resume 1` in a terminal. The plan is kept."), "No AI model answered: The plan is kept.");
  assert.equal(forChat("Harnessify never saw it stop. If they are its work, set accept_cut_off_head to 1."), "Harnessify never saw it stop.");
  const report = ["harnessify run -- FAILED while building (exit 11)", "First problem: No disk. Call osa_build again.", "Next: harnessify resume 1", "Review: osa_build is described well.", "", "Problems:", "  - No disk. Call osa_build again.", "Call osa_build with session_id.", `- ${ID} Make osa_build faster`].join("\n");
  assert.equal(endOfRun(report), ["FAILED while building (exit 11)", "First problem: No disk.", "Review: osa_build is described well.", "", "Problems:", "  - No disk.", `- ${ID} Make osa_build faster`].join("\n"));
});

// ---- the lines a person is told to run, run as they are, with the real git ----

const git = (dir: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd();
const text = async (...path: string[]): Promise<string> => (await readFile(join(...path), "utf8")).replaceAll("\r\n", "\n");
const WINDOWS = process.platform === "win32";
/** The shells people have: on Windows both of them. */
const SHELLS = WINDOWS ? (["cmd", "PowerShell"] as const) : (["sh"] as const);
/** Runs one line as a person does; its error, or null. */
const run = (line: string, shell: string = SHELLS[0]): string | null => {
  const r = shell === "PowerShell"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`${line}; exit $LASTEXITCODE`, "utf16le").toString("base64")], { encoding: "utf8" })
    : spawnSync(line, { shell: true, encoding: "utf8" });
  return r.status === 0 ? null : `${r.stderr}${r.stdout}`;
};
const blocks = (out: string): string[][] => [...out.matchAll(/```\n([\s\S]*?)\n```/g)].map((m) => (m[1] as string).split("\n"));

/** A project where an AI tool saved a commit KStack did not note: it changed `a.txt`, made `ai.txt`, and stopped tracking `local.cfg`, which git now ignores. */
async function cutOff(folder = "project"): Promise<{ dir: string; first: string; base: string }> {
  const dir = join(await realpath(await mkdtemp(join(tmpdir(), "kstack-lines-"))), folder);
  await mkdir(dir);
  git(dir, "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"], ["core.autocrlf", "false"]] as const) git(dir, "config", k, v);
  for (const f of ["a.txt", "b.txt", "local.cfg"]) await writeFile(join(dir, f), "first\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  const base = git(dir, "rev-parse", "HEAD");
  await writeFile(join(dir, "a.txt"), "first\nby the AI tool\n");
  await writeFile(join(dir, "ai.txt"), "x\n");
  await writeFile(join(dir, ".gitignore"), "local.cfg\n");
  git(dir, "rm", "-q", "--cached", "local.cfg");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "by the AI tool");
  await rm(join(dir, "local.cfg"));
  return { dir, first: git(dir, "rev-parse", "HEAD"), base };
}
const refusal = (first: string): string => `Turn 1 of phase 1 was cut off, and 1 commit(s) on the branch since it started cannot be shown to be its own work: x.\nThe commits (oldest first):\n- ${first} write\n- ${"f".repeat(40)} git reset --hard`;
async function takeOff(dir: string, first: string): Promise<string[]> {
  const out = (await wayOutOf(dir, RUN, refusal(first))) as string;
  const lines = blocks(out)[1];
  assert.ok(lines !== undefined, out);
  assert.ok(!out.includes("ffff") && !/--hard|--force| -f | -B /.test(out), "a text of an AI tool cannot choose the commit, and nothing is forced");
  return lines;
}

for (const shell of SHELLS) test(`the lines go back to the point before the commits and keep these on a branch; what is not committed stays, a staged version too (${shell})`, async () => {
  const { dir, first, base } = await cutOff();
  await writeFile(join(dir, "b.txt"), "my first version\n");
  git(dir, "add", "b.txt");
  await writeFile(join(dir, "b.txt"), "my second version\n");
  await writeFile(join(dir, "new.txt"), "my new file\n");
  for (const line of await takeOff(dir, first)) assert.equal(run(line, shell), null, line);
  assert.deepEqual([git(dir, "rev-parse", "main"), git(dir, "symbolic-ref", "--short", "HEAD"), git(dir, "rev-parse", `kept-${first.slice(0, 8)}-main`)], [base, "main", first]);
  assert.deepEqual([await text(dir, "a.txt"), git(dir, "show", ":b.txt"), await text(dir, "b.txt"), await text(dir, "new.txt")], ["first\n", "my first version", "my second version\n", "my new file\n"]);
  assert.equal(await wayOutOf("/project", RUN, "No disk."), null);
});

test("a file git ignores now, but the older commit has, is not overwritten", async () => {
  const { dir, first, base } = await cutOff();
  await writeFile(join(dir, "local.cfg"), "my own settings\n");
  const lines = await takeOff(dir, first);
  assert.match(lines.map((l) => run(l)).at(-1) as string, /overwritten[\s\S]*local\.cfg/);
  assert.equal(await text(dir, "local.cfg"), "my own settings\n");
  // As the chat says: copy the file somewhere else, and run the last line again. `continue` in between shows that line.
  assert.deepEqual(await takeOff(dir, first), [lines[0], lines.at(-1)]);
  await rm(join(dir, "local.cfg"));
  assert.equal(run(lines.at(-1) as string), null);
  assert.equal(git(dir, "rev-parse", "HEAD"), base);
});

test("a commit made between two tries stays on a branch, whichever lines are run again", async () => {
  for (const again of ["all", "last"] as const) {
    const { dir, first } = await cutOff();
    await writeFile(join(dir, "a.txt"), "mine\n");
    const lines = await takeOff(dir, first);
    assert.match(lines.map((l) => run(l)).at(-1) as string, /overwritten[\s\S]*a\.txt/);
    assert.equal(await text(dir, "a.txt"), "mine\n");
    git(dir, "commit", "-qam", "my own");
    const mine = git(dir, "rev-parse", "HEAD");
    for (const line of again === "all" ? lines : lines.slice(-1)) run(line);
    assert.equal(git(dir, "symbolic-ref", "--short", "HEAD"), "main");
    assert.equal(git(dir, "branch", "--format=%(refname:short)", "--contains", mine), `kept-${first.slice(0, 8)}-main`);
  }
  // Made after the lines were shown and before the first of them was run: then nothing goes back, and the next lines are new ones.
  const { dir, first, base } = await cutOff();
  const old = await takeOff(dir, first);
  await writeFile(join(dir, "b.txt"), "mine\n");
  git(dir, "commit", "-qam", "my own");
  const mine = git(dir, "rev-parse", "HEAD");
  for (const line of old) run(line);
  assert.equal(git(dir, "rev-parse", "main"), mine);
  for (const line of await takeOff(dir, first)) assert.equal(run(line), null, line);
  assert.deepEqual([git(dir, "rev-parse", "main"), git(dir, "rev-parse", `kept-${first.slice(0, 8)}.2-main`)], [base, mine]);
});

test("without a branch, and in a merge that is not finished", async () => {
  const { dir, first, base } = await cutOff();
  git(dir, "checkout", "-q", "--detach");
  for (const line of await takeOff(dir, first)) assert.equal(run(line), null, line);
  assert.deepEqual([git(dir, "rev-parse", "HEAD"), git(dir, "rev-parse", `kept-${first.slice(0, 8)}`)], [base, first]);

  git(dir, "checkout", "-q", "main");
  await writeFile(join(dir, ".git", "MERGE_HEAD"), `${base}\n`);
  const out = (await wayOutOf(dir, RUN, refusal(first))) as string;
  assert.match(out, /No line KStack could show you would be safe now[\s\S]*merge or rebase of yours is not finished/);
  assert.deepEqual(blocks(out), []);
});

const ODD = WINDOWS ? ["a $HOME b", "back`tick", "100%PATH%", "it's $5 (x86) & more"] : ["a $HOME b", "back`touch hacked`tick", 'quote " and \' $(id)', "back\\slash!", "it's (x86) & more"];
test("a folder name with signs a shell reads is one word of the line, and nothing in it runs", async () => {
  for (const name of ODD) {
    const { dir, first, base } = await cutOff(name);
    if (WINDOWS) assert.match((await wayOutOf(dir, RUN, refusal(first))) as string, /in PowerShell, not in the Command Prompt/);
    for (const line of await takeOff(dir, first)) assert.equal(run(line, SHELLS.at(-1)), null, line);
    assert.equal(git(dir, "rev-parse", "HEAD"), base, name);
  }
});

test("how a name is quoted", () => {
  assert.equal(shellWord("C:\\my project (x86)", true, /[$`%“”„]/), '"C:\\my project (x86)"');
  assert.equal(shellWord("C:\\it's $5", true, /[$`%“”„]/), "'C:\\it''s $5'");
  assert.equal(shellWord("/it's $5", false, /[$`"\\!]/), "'/it'\\''s $5'");
});

for (const [where, sub] of [["at the top", ""], ["a subfolder of a larger repository", "pkg"]] as const) for (const ignored of [false, true]) for (const shell of SHELLS) {
  test(`the stash line leaves nothing in the way and KStack's own files alone; the other brings everything back (project ${where}, .osa ${ignored ? "ignored" : "not ignored"}, ${shell})`, async () => {
    const { dir: top } = await cutOff();
    const project = join(top, sub);
    await mkdir(join(project, ".osa"), { recursive: true });
    await mkdir(join(top, "other"));
    if (ignored) await writeFile(join(top, ".gitignore"), ".osa/\nlocal.cfg\n");
    git(top, "commit", "-qam", "ignore", "--allow-empty");
    await writeFile(join(project, ".osa", "state"), "KStack's\n");
    await writeFile(join(top, "b.txt"), "staged\n");
    git(top, "add", "b.txt");
    await writeFile(join(top, "b.txt"), "later\n");
    await writeFile(join(top, "other", "new.txt"), "new\n");
    assert.ok((await workingTreeChanges(project, [".osa"])).hasAny);
    const [aside, back] = blocks((await wayOutOf(project, RUN, "The main repository has 1 untracked file outside .osa. Nothing was merged.")) as string).flat() as [string, string];
    assert.equal(run(aside, shell), null, aside);
    assert.ok(!(await workingTreeChanges(project, [".osa"])).hasAny, "KStack finds nothing in the way now");
    assert.equal(await text(project, ".osa", "state"), "KStack's\n");
    assert.equal(run(back, shell), null, back);
    assert.deepEqual([git(top, "show", ":b.txt"), await text(top, "b.txt"), await text(top, "other", "new.txt")], ["staged", "later\n", "new\n"]);
  });
}

test("ACP.md tells nobody to throw their changes away", async () => {
  assert.doesNotMatch(await readFile(new URL("../../docs/osa/ACP.md", import.meta.url), "utf8"), /--hard|checkout -f|clean -f/);
});
