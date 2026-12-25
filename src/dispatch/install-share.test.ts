// `build.parallel.sharedInstall`: one install for the parts of a phase, copied to the others. Real git worktrees; the install itself is a closure that writes a
// small `node_modules` (files, a relative link, npm's hidden lockfile), so no package manager runs and nothing is downloaded.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, readlink, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, basename, join, win32 } from "node:path";
import { runProcess } from "../util/exec.ts";
import { createPartWorktree } from "../verify/worktree.ts";
import { runInstallStep, type InstallStepResult } from "./install-command.ts";
import { createInstallShare, isNodeInstaller, WARM_DIR_NAME, type InstallShare } from "./install-share.ts";

const RUN = "6f1c2d3e-4a5b-4c6d-8e7f-901a2b3c4d5e";
const GIT_TIMEOUT_MS = 120_000;
const NPM_CI = ["npm", "ci"] as const;

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const result = await runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

interface Setup {
  readonly repo: string;
  readonly root: string;
  readonly base: string;
  readonly dirs: readonly string[];
}

async function setup(t: { after: (fn: () => Promise<void>) => void }, opts: { readonly gitignore?: string; readonly parts?: number; readonly sub?: string } = {}): Promise<Setup> {
  const repo = await mkdtemp(join(tmpdir(), "osa-share-repo-"));
  const root = await mkdtemp(join(tmpdir(), "osa-share-root-"));
  t.after(async () => {
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  await git(repo, ["init", "--quiet", "-b", "main"]);
  await git(repo, ["config", "user.email", "t@example.com"]);
  await git(repo, ["config", "user.name", "t"]);
  await writeFile(join(repo, ".gitignore"), opts.gitignore ?? "node_modules/\n.venv/\n", "utf8");
  await writeFile(join(repo, "package.json"), '{"name":"fixture"}\n', "utf8");
  if (opts.sub !== undefined) {
    await mkdir(join(repo, opts.sub));
    await writeFile(join(repo, opts.sub, "package.json"), '{"name":"in a subfolder"}\n', "utf8");
  }
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "--quiet", "-m", "base"]);
  const base = await git(repo, ["rev-parse", "HEAD"]);
  const dirs: string[] = [];
  for (const letter of ["a", "b", "c", "d", "e"].slice(0, opts.parts ?? 3)) {
    const created = await createPartWorktree({ repoDir: repo, root: join(root, "wt"), runId: RUN, part: `p1-${letter}`, baseSha: base });
    if (!created.created) throw new Error(created.reason);
    dirs.push(join(created.path, opts.sub ?? ""));
  }
  return { repo, root: join(root, "wt"), base, dirs };
}

const OK_RESULT = (dir: string): InstallStepResult => ({ ran: true, ok: true, alreadyInstalled: false, command: "npm ci", exitCode: 0, durationMs: 5, outputTail: "", reason: null });

/** What a package manager leaves: a package, a relative link into it, npm's hidden lockfile. `extra` runs after, to make the result unusual. */
async function fakeInstall(dir: string, extra?: (dir: string) => Promise<void>): Promise<InstallStepResult> {
  const modules = join(dir, "node_modules");
  await mkdir(join(modules, "left-pad"), { recursive: true });
  await mkdir(join(modules, ".bin"), { recursive: true });
  await writeFile(join(modules, "left-pad", "index.js"), "module.exports = (s) => s;\n", "utf8");
  await symlink("../left-pad/index.js", join(modules, ".bin", "left-pad"));
  await writeFile(join(modules, ".package-lock.json"), '{"lockfileVersion":3}\n', "utf8");
  await extra?.(dir);
  return OK_RESULT(dir);
}

interface Counter {
  readonly installs: string[];
}

function runner(s: Setup, counter: Counter, share: InstallShare, extra?: (dir: string) => Promise<void>, fail = false) {
  return (dir: string) =>
    share.run({
      partName: basename(dir),
      worktreeDir: dir,
      install: async () => {
        counter.installs.push(dir);
        if (fail) return { ran: true, ok: false, alreadyInstalled: false, command: "npm ci", exitCode: 1, durationMs: 1, outputTail: "", reason: "The install command exited with code 1; it is not retried." };
        return fakeInstall(dir, extra);
      },
    });
}

test("isNodeInstaller: only npm (also as a Windows shim or a path) shares; pnpm, yarn, bun and anything else run the command in every part", () => {
  for (const argv of [["npm", "ci"], ["/usr/bin/npm", "ci"], ["npm.cmd", "ci"]]) {
    assert.equal(isNodeInstaller(argv), true, argv.join(" "));
  }
  for (const argv of [["pip", "install", "-r", "requirements.txt"], ["python", "-m", "venv", ".venv"], ["make", "deps"], ["pnpm", "install", "--frozen-lockfile"], ["yarn"], ["bun", "install"], ["C:\\tools\\yarn.exe"], ["npx", "something"], ["node", "install.js"], []]) {
    assert.equal(isNodeInstaller(argv), false, argv.join(" "));
  }
  assert.equal(createInstallShare({ installCommand: ["pip", "install", "x"], root: "/nowhere", baseSha: "a".repeat(40) }), null, "a command it cannot stand in for gets no share: every part runs it");
});

test("three parts start together: the command runs once, the other two copy its node_modules (links kept, marker written), and the side folder is removed", async (t) => {
  const s = await setup(t);
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const out = await Promise.all(s.dirs.map(runner(s, counter, share)));
  assert.equal(counter.installs.length, 1, "one real install");
  assert.deepEqual(out.map((o) => o.how).sort(), ["copied", "copied", "ran"]);
  assert.ok(out.every((o) => o.result.ok));
  for (const dir of s.dirs) {
    assert.equal(await readFile(join(dir, "node_modules", "left-pad", "index.js"), "utf8"), "module.exports = (s) => s;\n");
    // Windows reports a relative link with backslashes ("..\\left-pad\\index.js"), whatever separator it was made with. There the link must still be
    // relative, and name the same place; elsewhere the text must be exactly what was made.
    const link = await readlink(join(dir, "node_modules", ".bin", "left-pad"));
    assert.equal(isAbsolute(link) || win32.isAbsolute(link), false, "a link is not made absolute by the copy");
    assert.equal(process.platform === "win32" ? link.split("\\").join("/") : link, "../left-pad/index.js", "a relative link stays relative");
    assert.equal((await git(dir, ["status", "--porcelain"])).replace(/^\?\? \.osa\/$/m, ""), "", "the copy is ignored by git and changes no tracked file");
  }
  const copied = out.findIndex((o) => o.how === "copied");
  const dir = s.dirs[copied] as string;
  const marker = JSON.parse(await readFile(join(dir, ".osa", "install-step.json"), "utf8")) as { copied_from?: string; command: string };
  assert.equal(marker.command, "npm ci");
  assert.match(marker.copied_from ?? "", /^p1-/);
  // The marker makes the ordinary install step a no-op for a copied worktree, as it is for an installed one.
  const again = await runInstallStep({ worktreeDir: dir, partName: "p1", installCommand: NPM_CI, timeoutMs: 1000 });
  assert.equal(again.alreadyInstalled, true);
  assert.equal(existsSync(join(s.root, WARM_DIR_NAME)), true, "the side folder exists while the parts run");
  await share.dispose();
  assert.equal(existsSync(join(s.root, WARM_DIR_NAME)), false);
  await share.dispose();
  assert.ok(out.every((o) => o.copyMs !== null || o.how === "ran"));
});

test("a project in a subfolder: its .osa/, which git does not ignore, does not stop the parts from sharing one install", async (t) => {
  const s = await setup(t, { sub: "mein prøjekt" });
  for (const dir of s.dirs) {
    await mkdir(join(dir, ".osa"));
    await writeFile(join(dir, ".osa", "note.txt"), "KStack's own\n", "utf8");
  }
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const out = await Promise.all(s.dirs.map(runner(s, counter, share)));
  await share.dispose();
  assert.deepEqual(out.map((o) => o.how).sort(), ["copied", "copied", "ran"]);
});

test("the install changed more than node_modules: nothing is copied, and every part runs the command in its own worktree, with the reason", async (t) => {
  const s = await setup(t);
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const out = await Promise.all(s.dirs.map(runner(s, counter, share, async (dir) => mkdir(join(dir, ".venv"), { recursive: true }).then(() => writeFile(join(dir, ".venv", "pyvenv.cfg"), "home = /abs\n", "utf8")))));
  assert.equal(counter.installs.length, 3);
  assert.deepEqual(out.map((o) => o.how).sort(), ["fallback", "fallback", "ran"]);
  assert.match(out.find((o) => o.how === "fallback")?.reason ?? "", /ignored paths other than node_modules/);
  assert.equal(existsSync(join(s.root, WARM_DIR_NAME, "node_modules")), false);
  await share.dispose();
});

test("a node_modules tied to its own worktree is not copied: an absolute link, or a file holding the worktree's path, makes every other part run the command", async (t) => {
  const tie: [string, (dir: string) => Promise<void>][] = [
    ["absolute link", async (dir) => symlink(join(dir, "package.json"), join(dir, "node_modules", "tied"))],
    ["file with the worktree path", async (dir) => writeFile(join(dir, "node_modules", "left-pad", "config.gypi"), `{"build_dir":"${dir}/build"}\n`, "utf8")],
  ];
  for (const [label, extra] of tie) {
    const s = await setup(t);
    const counter: Counter = { installs: [] };
    const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
    const out = await Promise.all(s.dirs.map(runner(s, counter, share, extra)));
    assert.equal(counter.installs.length, 3, label);
    assert.deepEqual(out.map((o) => o.how).sort(), ["fallback", "fallback", "ran"], label);
    assert.match(out.find((o) => o.how === "fallback")?.reason ?? "", /tied to its own worktree/, label);
    await share.dispose();
  }
});

test("the install changed a tracked file, or left a file git does not ignore: the same fallback", async (t) => {
  for (const extra of [(dir: string) => writeFile(join(dir, "package.json"), '{"name":"changed"}\n', "utf8"), (dir: string) => writeFile(join(dir, "stray.txt"), "x", "utf8")]) {
    const s = await setup(t, { parts: 2 });
    const counter: Counter = { installs: [] };
    const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
    const out = await Promise.all(s.dirs.map(runner(s, counter, share, extra)));
    assert.equal(counter.installs.length, 2);
    assert.deepEqual(out.map((o) => o.how).sort(), ["fallback", "ran"]);
    assert.match(out.find((o) => o.how === "fallback")?.reason ?? "", /changed or untracked files/);
    await share.dispose();
  }
});

test("node_modules that git does not ignore is not copied (the repository's .gitignore decides)", async (t) => {
  const s = await setup(t, { gitignore: ".venv/\n", parts: 2 });
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const out = await Promise.all(s.dirs.map(runner(s, counter, share)));
  assert.equal(counter.installs.length, 2);
  assert.ok(out.every((o) => o.how !== "copied"));
  await share.dispose();
});

test("the first install fails: the other parts do not wait on a copy, they run the command themselves, each with its own result", async (t) => {
  const s = await setup(t, { parts: 2 });
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const out = await Promise.all(s.dirs.map(runner(s, counter, share, undefined, true)));
  assert.equal(counter.installs.length, 2);
  assert.ok(out.every((o) => !o.result.ok), "a failure is reported as it was: not retried, not hidden");
  assert.equal(out.find((o) => o.how === "fallback")?.reason, "the first part's install did not succeed");
  await share.dispose();
});

test("a copy that does not match the warm folder is refused and nothing is left where node_modules belongs: the part runs the command", async (t) => {
  const s = await setup(t, { parts: 2 });
  const counter: Counter = { installs: [] };
  let copies = 0;
  const share = createInstallShare({
    installCommand: NPM_CI,
    root: s.root,
    baseSha: s.base,
    // The first copy (the warm one) is made properly; the second (into a worktree) loses a package.
    copyDir: async (from, to) => {
      const { cp } = await import("node:fs/promises");
      await cp(from, to, { recursive: true, verbatimSymlinks: true });
      copies += 1;
      if (copies === 2) await rm(join(to, "left-pad"), { recursive: true, force: true });
    },
  }) as InstallShare;
  const leader = await runner(s, counter, share)(s.dirs[0] as string);
  const follower = await runner(s, counter, share)(s.dirs[1] as string);
  assert.equal(leader.how, "ran");
  assert.equal(follower.how, "fallback");
  assert.match(follower.reason ?? "", /does not match the warm folder/);
  assert.equal(counter.installs.length, 2, "the follower ran the command itself");
  assert.deepEqual((await readdir(join(s.dirs[1] as string, "node_modules"))).sort(), [".bin", ".package-lock.json", "left-pad"], "what is there is the real install, not the bad copy");
  assert.equal(existsSync(join(s.dirs[1] as string, ".osa", "install-copy")), false, "the staging folder is gone");
  await share.dispose();
});

test("a worktree that already has node_modules, or is not at the base commit, is not copied over", async (t) => {
  const s = await setup(t, { parts: 3 });
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  await runner(s, counter, share)(s.dirs[0] as string);
  await mkdir(join(s.dirs[1] as string, "node_modules"), { recursive: true });
  const present = await runner(s, counter, share)(s.dirs[1] as string);
  assert.equal(present.how, "fallback");
  assert.match(present.reason ?? "", /already has ignored paths/);
  await writeFile(join(s.dirs[2] as string, "moved.txt"), "x", "utf8");
  await git(s.dirs[2] as string, ["add", "moved.txt"]);
  await git(s.dirs[2] as string, ["-c", "user.email=t@example.com", "-c", "user.name=t", "commit", "--quiet", "-m", "moved"]);
  const moved = await runner(s, counter, share)(s.dirs[2] as string);
  assert.equal(moved.how, "fallback");
  assert.match(moved.reason ?? "", /not at the phase's base commit/);
  await share.dispose();
});

test("a part whose own marker says it is installed was not run, so the next part does not copy from it and runs the command", async (t) => {
  const s = await setup(t, { parts: 2 });
  const counter: Counter = { installs: [] };
  const share = createInstallShare({ installCommand: NPM_CI, root: s.root, baseSha: s.base }) as InstallShare;
  const first = await share.run({ partName: "p1-a", worktreeDir: s.dirs[0] as string, install: () => Promise.resolve({ ran: false, ok: true, alreadyInstalled: true, command: "npm ci", exitCode: null, durationMs: 0, outputTail: "", reason: null }) });
  assert.equal(first.how, "ran");
  const second = await runner(s, counter, share)(s.dirs[1] as string);
  assert.equal(second.how, "fallback");
  assert.equal(counter.installs.length, 1);
  assert.equal((await lstat(join(s.dirs[1] as string, "node_modules"))).isDirectory(), true);
  await share.dispose();
});
