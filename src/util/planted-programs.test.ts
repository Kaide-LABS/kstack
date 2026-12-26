// A project that someone else wrote can hold a program with the name of a tool (git.exe, claude.cmd, taskkill.exe). None of them may be started by
// its bare name. Every planted program here only writes a marker file.

import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { makeTextCall } from "../dispatch/text-call.ts";
import { runInstallStep } from "../dispatch/install-command.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { fakeModel, samplePrd, tempGitRepo } from "../osa/fixtures.test.ts";
import { FakeWorld, opts } from "../osa/legacy-world.test.ts";
import { runOsaCommand } from "../osa/pipeline.ts";
import { planSeats } from "../osa/seats.ts";
import { createPin } from "../osa/test-command.ts";
import { runTestSuite } from "../osa/test-runner.ts";
import { suitePassesAtHead } from "../premortem/premortem.ts";
import { gitVersion } from "../verify/git.ts";
import { buildProviderPreflightReport, runPreflight } from "../verify/preflight.ts";
import { afterApproval, runInteractive, runProcess, startLongLived } from "./exec.ts";
import type { RunProcessOptions } from "./exec.ts";

const WINDOWS = process.platform === "win32";
const onlyWindows = { skip: WINDOWS ? false : "Windows looks in the working folder first; other systems do not" };
const EXTENSIONS = WINDOWS ? [".exe", ".com", ".cmd", ".bat"] : [""];

interface Place {
  readonly root: string;
  /** The project somebody else wrote: a Git repository with a space in its name. */
  readonly project: string;
  /** Names of the planted programs that ran, sorted. */
  ran(): Promise<string[]>;
  /** Puts a program that only leaves a marker at `dir`/`name`. */
  plant(dir: string, name: string): Promise<void>;
  /** Puts an honest tool in `dir` that prints `text`: a `.cmd` shim as npm makes them on Windows, a script elsewhere. */
  tool(dir: string, name: string, text: string): Promise<void>;
}

const changedIn = new WeakMap<TestContext, Set<string>>();

/** Sets environment variables until the test ends. On Windows `process.env` does not care about case. Set twice in a test, the first value comes back. */
function setEnv(t: TestContext, values: Readonly<Record<string, string>>): void {
  const changed = changedIn.get(t) ?? new Set();
  changedIn.set(t, changed);
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
    if (changed.has(name)) continue;
    changed.add(name);
    t.after(() => {
      if (before === undefined) delete process.env[name];
      else process.env[name] = before;
    });
  }
}

async function place(t: TestContext): Promise<Place> {
  const root = await mkdtemp(join(tmpdir(), "ks planted-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const project = join(root, "their project");
  const markers = join(root, "markers");
  await mkdir(join(project, ".git"), { recursive: true });
  await mkdir(markers);
  if (WINDOWS) {
    // A planted .exe or .com is a copy of node under another name. This hook leaves the marker, whatever the arguments are, and ends it.
    const hook = join(root, "mark.cjs");
    const own = basename(process.execPath).toLowerCase();
    await writeFile(
      hook,
      `const name = require("node:path").basename(process.execPath);\n` +
        `if (name.toLowerCase() !== ${JSON.stringify(own)} || process.execPath.includes("their project")) { require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(markers)}, name), ""); process.exit(0); }\n`,
    );
    setEnv(t, { NODE_OPTIONS: `--require "${hook.replaceAll("\\", "\\\\")}"` });
  }
  return {
    root,
    project,
    ran: async () => (await readdir(markers)).map((n) => n.toLowerCase()).sort(),
    plant: async (dir, name) => {
      await mkdir(dir, { recursive: true });
      const file = join(dir, name);
      if (/\.(exe|com)$/i.test(name)) await link(process.execPath, file).catch(() => copyFile(process.execPath, file));
      else if (WINDOWS) await writeFile(file, `@echo planted> "${join(markers, name)}"\r\n`);
      else await writeFile(file, `#!/bin/sh\n: > '${join(markers, name)}'\n`);
      if (!WINDOWS) await chmod(file, 0o755);
    },
    tool: async (dir, name, text) => {
      await mkdir(dir, { recursive: true });
      if (WINDOWS) return writeFile(join(dir, `${name}.cmd`), `@echo ${text}\r\n`);
      await writeFile(join(dir, name), `#!/bin/sh\necho '${text}'\n`);
      await chmod(join(dir, name), 0o755);
    },
  };
}

// Not `--version`: a copy of node answers that before it runs the hook that leaves the marker.
const startIn = (cwd: string, command: string, more: Partial<RunProcessOptions> = {}) => runProcess({ command, args: ["now"], cwd, timeoutMs: 30_000, ...more });
const monitored: Partial<RunProcessOptions> = { activity: { stallMs: 30_000, pollMs: 5_000, probes: [] } };

for (const ext of EXTENSIONS) {
  for (const [how, more] of [["with the shell fallback", {}], ["without the shell fallback", { noShellFallback: true }], ["as a build turn", monitored]] as const) {
    test(`a program planted in the project as "tool${ext}" is not started, ${how}`, { timeout: 60_000 }, async (t) => {
      const p = await place(t);
      await p.plant(p.project, `kstool${ext}`);
      const r = await startIn(p.project, "kstool", more);
      assert.deepEqual(await p.ran(), []);
      assert.notEqual(r.exitCode, 0);
    });
  }

  for (const entry of ["", ".", "bin", join("..", "their project", "bin")]) {
    test(`a program planted as "tool${ext}" is not started through the PATH entry "${entry}"`, { timeout: 60_000 }, async (t) => {
      const p = await place(t);
      await p.plant(join(p.project, entry.endsWith("bin") ? "bin" : "."), `kstool${ext}`);
      for (const path of [`${entry}${delimiter}${process.env["PATH"] ?? ""}`, `${process.env["PATH"] ?? ""}${delimiter}${entry}`]) {
        const env = { ...(process.env as Record<string, string>) };
        for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
        for (const more of [{}, { noShellFallback: true }, monitored]) {
          assert.notEqual((await startIn(p.project, "kstool", { ...more, env: { ...env, PATH: path } })).exitCode, 0);
        }
      }
      assert.deepEqual(await p.ran(), []);
    });
  }
}

test("git: the installed one answers, not the one in the project", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(p.project, `git${ext}`);
  setEnv(t, { PATH: `.${delimiter}${process.env["PATH"] ?? ""}` });
  assert.match((await gitVersion(p.project)) ?? "", /^git version /);
  assert.deepEqual(await p.ran(), []);
});

test("a child that KStack starts, and that starts git itself, gets the installed git too", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(p.project, `git${ext}`);
  setEnv(t, { PATH: `.${delimiter}${process.env["PATH"] ?? ""}` });
  const throughNode = await runProcess({
    command: process.execPath,
    args: ["-e", 'process.stdout.write(require("node:child_process").execFileSync("git", ["--version"]))'],
    cwd: p.project,
    timeoutMs: 30_000,
  });
  assert.match(throughNode.stdout, /^git version /);
  const throughShell = await runProcess({ command: WINDOWS ? "cmd.exe" : "/bin/sh", args: [...(WINDOWS ? ["/d", "/c"] : ["-c"]), "git --version"], cwd: p.project, timeoutMs: 30_000 });
  assert.match(throughShell.stdout, /^git version /);
  assert.deepEqual(await p.ran(), []);
});

test("Windows: planted cmd.exe and taskkill.exe are not started by the shell fallback or by a stop", { timeout: 90_000, ...onlyWindows }, async (t) => {
  const p = await place(t);
  for (const name of ["cmd.exe", "taskkill.exe", "taskkill.com"]) await p.plant(p.project, name);
  await p.tool(join(p.root, "npm tools"), "ksshim", "honest");
  setEnv(t, { PATH: `${join(p.root, "npm tools")}${delimiter}${process.env["PATH"] ?? ""}` });
  const home = process.cwd();
  process.chdir(p.project);
  t.after(() => process.chdir(home));
  assert.equal((await startIn(p.project, "ksshim")).stdout.trim(), "honest");
  for (const killTree of [false, true]) {
    const r = await runProcess({ command: process.execPath, args: ["-e", "setTimeout(() => undefined, 60000)"], cwd: p.project, timeoutMs: 1000, killTree });
    assert.equal(r.timedOut, true);
  }
  assert.deepEqual(await p.ran(), []);
  process.chdir(home);
});

test("a program that stays open is not taken from the project", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(p.project, `kstool${ext}`);
  setEnv(t, { PATH: `.${delimiter}${process.env["PATH"] ?? ""}` });
  const open = await startLongLived({ command: "kstool", args: [], cwd: p.project });
  await open.stop();
  await open.exited;
  assert.deepEqual(await p.ran(), []);
});

test("the editor at the approval question is not taken from the project", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(p.project, `kstool${ext}`);
  setEnv(t, { PATH: `.${delimiter}${process.env["PATH"] ?? ""}` });
  assert.notEqual(await runInteractive("kstool", p.project), 0);
  assert.deepEqual(await p.ran(), []);
});

test("an honest tool in a folder with spaces is started, also when the project holds one of the same name", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const tools = join(p.root, "my tools", "npm");
  await p.tool(tools, "kstool", "honest");
  for (const ext of EXTENSIONS) await p.plant(p.project, `kstool${ext}`);
  setEnv(t, { PATH: `${tools}${delimiter}${process.env["PATH"] ?? ""}` });
  assert.equal((await startIn(p.project, "kstool")).stdout.trim(), "honest");
  assert.equal((await startIn(p.project, "kstool", monitored)).stdout.trim(), "honest");
  assert.deepEqual(await p.ran(), []);
});

test("a tool that is only inside the project is refused with a clear message, also when PATH names its folder in full", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "tools");
  for (const ext of EXTENSIONS) await p.plant(inside, `kstool${ext}`);
  setEnv(t, { PATH: `${inside}${delimiter}${process.env["PATH"] ?? ""}` });
  const r = await startIn(p.project, "kstool");
  assert.equal(r.exitCode, null);
  assert.match(r.stderr, /KStack did not start kstool: it was found only at .*tools.*inside the project.*Install kstool outside the project/);
  await p.tool(join(p.root, "outside"), "kstool", "honest");
  setEnv(t, { PATH: `${inside}${delimiter}${join(p.root, "outside")}${delimiter}${process.env["PATH"] ?? ""}` });
  assert.equal((await startIn(p.project, "kstool")).stdout.trim(), "honest", "the next one on PATH is taken");
  assert.deepEqual(await p.ran(), []);
});

test("Windows: a program that lies only in the working folder is refused with the same message", { timeout: 60_000, ...onlyWindows }, async (t) => {
  const p = await place(t);
  await p.plant(p.project, "kstool.cmd");
  assert.match((await startIn(p.project, "kstool")).stderr, /KStack did not start kstool: it was found only at .*kstool\.cmd/i);
});

test("the project's own approved command may run programs of the project", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "venv", "bin");
  await p.tool(inside, "kstool", "from the project");
  await p.tool(p.project, "build-it", "built");
  for (const path of [inside, join("venv", "bin")]) {
    setEnv(t, { PATH: `${path}${delimiter}${process.env["PATH"] ?? ""}` });
    assert.equal((await startIn(p.project, "kstool", { projectCommand: true })).stdout.trim(), "from the project");
  }
  // A script of the project that calls its neighbour as people write it: by the bare name on Windows.
  const shell = WINDOWS ? { command: "cmd.exe", args: ["/d", "/c", "build-it"] } : { command: "sh", args: ["-c", "./build-it"] };
  assert.equal((await runProcess({ ...shell, cwd: p.project, timeoutMs: 30_000, projectCommand: true })).stdout.trim(), "built");
});

test("the home folder as a Git repository (dotfiles) does not make the tools in it part of a project", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  await mkdir(join(p.root, ".git"));
  setEnv(t, WINDOWS ? { USERPROFILE: p.root } : { HOME: p.root });
  await p.tool(join(p.root, ".local", "bin"), "kstool", "honest");
  setEnv(t, { PATH: `${join(p.root, ".local", "bin")}${delimiter}${process.env["PATH"] ?? ""}` });
  assert.equal((await startIn(p.project, "kstool")).stdout.trim(), "honest");
});

test("programs still start when the folder KStack was started in is gone", { skip: WINDOWS ? "Windows does not let that folder be deleted" : false }, async (t) => {
  const p = await place(t);
  const home = process.cwd();
  const gone = join(p.root, "gone");
  await mkdir(gone);
  process.chdir(gone);
  try {
    await rm(gone, { recursive: true });
    assert.match((await gitVersion(p.project)) ?? "", /^git version /);
  } finally {
    process.chdir(home);
  }
});

/** The environment of this process with `path` as its only PATH, spelled as asked for, and `more` on top. */
function envWith(path: string, spelled = "PATH", more: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined && e[0].toUpperCase() !== "PATH"));
  return { ...env, [spelled]: path, ...more };
}

/** A folder that holds the real node under its own name and nothing else (a real AI tool may lie beside the real one). */
async function nodeFolder(root: string): Promise<string> {
  const dir = join(root, "only node");
  await mkdir(dir, { recursive: true });
  const file = join(dir, WINDOWS ? "node.exe" : "node");
  if (WINDOWS) await link(process.execPath, file).catch(() => copyFile(process.execPath, file));
  else await symlink(process.execPath, file);
  return dir;
}

/** An AI tool as npm installs it: a script that is started by the `node` on PATH, and that starts `git` itself. */
async function npmTool(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const script = `#!/usr/bin/env node\nconst r = require("node:child_process").spawnSync("git", ["--version"], { encoding: "utf8" });\nprocess.stdout.write("tool ran; " + r.stdout);\n`;
  await writeFile(join(dir, WINDOWS ? `${name}.js` : name), script);
  if (WINDOWS) await writeFile(join(dir, `${name}.cmd`), `@node "%~dp0${name}.js" %*\r\n`);
  else await chmod(join(dir, name), 0o755);
}

const realGitFolder = async (): Promise<string> => {
  for (const dir of (process.env["PATH"] ?? "").split(delimiter)) if (await stat(join(dir, WINDOWS ? "git.exe" : "git")).catch(() => null)) return dir;
  throw new Error("no git on PATH");
};

for (const [how, more] of [["a call", {}], ["a watched call", monitored]] as const) {
  test(`before the approval, a tool that npm installed gets the real node and git, also when PATH begins with a folder of the project (${how})`, { timeout: 60_000 }, async (t) => {
    const p = await place(t);
    const bin = join(p.project, "node_modules", ".bin");
    for (const name of ["node", "git"]) for (const ext of EXTENSIONS) await p.plant(bin, name + ext);
    await npmTool(join(p.root, "tools"), "kstool");
    const env = envWith([bin, join(p.root, "tools"), await nodeFolder(p.root), await realGitFolder()].join(delimiter));
    const r = await startIn(p.project, "kstool", { ...more, env });
    assert.match(r.stdout, /^tool ran; git version /, r.stderr);
    assert.deepEqual(await p.ran(), []);
  });
}

test("after the approval a turn keeps the project's folders on PATH (a virtual environment), but not relative entries, and its tool is not taken from there", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const venv = join(p.project, "venv", "bin");
  for (const ext of EXTENSIONS) await p.plant(venv, `kstool${ext}`);
  await p.tool(join(p.root, "tools"), "kstool", "honest");
  const path = [venv, ".", join(p.root, "tools")].join(delimiter);
  assert.equal((await startIn(p.project, "kstool", { keepProjectPath: true, env: envWith(path) })).stdout.trim(), "honest");
  assert.deepEqual(await p.ran(), []);
  const pathOfChild = async (more: Partial<RunProcessOptions>): Promise<string> =>
    (await runProcess({ command: process.execPath, args: ["-p", "process.env.PATH"], cwd: p.project, timeoutMs: 30_000, env: envWith(path), ...more })).stdout.trim();
  assert.equal(await pathOfChild({ keepProjectPath: true }), [venv, join(p.root, "tools")].join(delimiter));
  assert.equal(await pathOfChild({}), join(p.root, "tools"));
  assert.equal(await pathOfChild({ projectCommand: true }), path, "the approved command keeps PATH as it is written");
});

test("a link that leads into the project, and a project that is opened through a link, do not hide a planted program", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(join(p.project, "tools"), `kstool${ext}`);
  const into = join(p.root, "looks harmless");
  await symlink(join(p.project, "tools"), into, "junction");
  assert.match((await startIn(p.project, "kstool", { env: envWith(into) })).stderr, /^KStack did not start kstool/);
  // The project is a subfolder of the repository and is opened through a link: going up from the link never meets the repository.
  await mkdir(join(p.project, "packages", "app"), { recursive: true });
  const opened = join(p.root, "short");
  await symlink(join(p.project, "packages", "app"), opened, "junction");
  assert.match((await startIn(opened, "kstool", { env: envWith(join(p.project, "tools")) })).stderr, /^KStack did not start kstool/);
  assert.deepEqual(await p.ran(), []);
});

test("the project is the outermost repository, and the one KStack was started in counts too", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  for (const ext of EXTENSIONS) await p.plant(join(p.project, "tools"), `kstool${ext}`);
  const env = envWith(join(p.project, "tools"));
  const inner = join(p.project, "vendor", "inner");
  await mkdir(join(inner, ".git"), { recursive: true });
  assert.match((await startIn(inner, "kstool", { env })).stderr, /^KStack did not start kstool/);
  const elsewhere = join(p.root, "elsewhere");
  await mkdir(elsewhere);
  const home = process.cwd();
  process.chdir(p.project);
  try {
    assert.match((await startIn(elsewhere, "kstool", { env })).stderr, /^KStack did not start kstool/);
  } finally {
    process.chdir(home);
  }
  assert.deepEqual(await p.ran(), []);
});

test("a file that may not be run is passed over for the next one on PATH", { timeout: 60_000, skip: WINDOWS ? "Windows has no such mark on a file" : false }, async (t) => {
  const p = await place(t);
  await p.tool(join(p.root, "one"), "kstool", "wrong");
  await chmod(join(p.root, "one", "kstool"), 0o644);
  await p.tool(join(p.root, "two"), "kstool", "honest");
  assert.equal((await startIn(p.project, "kstool", { env: envWith([join(p.root, "one"), join(p.root, "two")].join(delimiter)) })).stdout.trim(), "honest");
});

test("Windows: without PATHEXT, with Path for PATH, with both, and with quotes in PATH the tool is found", { timeout: 60_000, ...onlyWindows }, async (t) => {
  const p = await place(t);
  const tools = join(p.root, "my;tools");
  await p.tool(tools, "kstool", "honest");
  const noPathext = envWith(`"${tools}"`);
  for (const key of Object.keys(noPathext)) if (key.toUpperCase() === "PATHEXT") delete noPathext[key];
  for (const [what, env] of [
    ["no PATHEXT", noPathext],
    ["Path", envWith(`"${tools}"`, "Path")],
    ["PATH beside Path: the first in sorted order counts, as in Node", envWith(`"${tools}"`, "PATH", { Path: "C:\\nowhere" })],
  ] as const) {
    assert.equal((await startIn(p.project, "kstool", { env })).stdout.trim(), "honest", what);
  }
});

test("Windows: an .exe further down PATH comes before a .cmd", { timeout: 60_000, ...onlyWindows }, async (t) => {
  const p = await place(t);
  await p.tool(join(p.root, "one"), "node", "the .cmd");
  const r = await runProcess({ command: "node", args: ["-p", "'the .exe'"], cwd: p.project, timeoutMs: 30_000, env: envWith([join(p.root, "one"), await nodeFolder(p.root)].join(delimiter)) });
  assert.equal(r.stdout.trim(), "the .exe");
});

test("Windows: a .cmd tool in a folder with % in its name is named in a clear message, and the next one on PATH is taken", { timeout: 60_000, ...onlyWindows }, async (t) => {
  const p = await place(t);
  const odd = join(p.root, "50% tools");
  await p.tool(odd, "kstool", "wrong");
  const r = await startIn(p.project, "kstool", { env: envWith(odd) });
  assert.equal(r.exitCode, null);
  assert.match(r.stderr, /^KStack did not start kstool: it was found only at .*50% tools.*"%" in its name/);
  await p.tool(join(p.root, "tools"), "kstool", "honest");
  assert.equal((await startIn(p.project, "kstool", { env: envWith([odd, join(p.root, "tools")].join(delimiter)) })).stdout.trim(), "honest");
});

const APPS = join(process.env["LOCALAPPDATA"] ?? "", "Microsoft", "WindowsApps");
const winget = WINDOWS && (await stat(join(APPS, "winget.exe")).then(() => "no alias", (err: NodeJS.ErrnoException) => err.code)) === "EACCES";
test("Windows: a tool behind an app execution alias, as the Microsoft Store makes them, is started", { timeout: 60_000, skip: winget ? false : "needs winget, which has such an alias" }, async (t) => {
  const p = await place(t);
  const r = await runProcess({ command: "winget", args: ["--version"], cwd: p.project, timeoutMs: 50_000, env: envWith(APPS) });
  assert.match(r.stdout, /^v\d+\./, r.stderr);
});

test("an account without a home folder: programs still start", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  // Node throws in such an account. No test can make one, so the answer of node:os is replaced in a process of its own.
  const script =
    `const os = require("node:os"); os.homedir = () => { throw new Error("uv_os_homedir returned ENOENT"); }; require("node:module").syncBuiltinESMExports();\n` +
    `import(${JSON.stringify(new URL("./exec.ts", import.meta.url).href)}).then(({ runProcess }) => runProcess({ command: "git", args: ["--version"], cwd: process.cwd(), timeoutMs: 9000 })).then((r) => process.stdout.write(r.stdout));`;
  const r = await runProcess({ command: process.execPath, args: ["-e", script], cwd: p.project, timeoutMs: 50_000 });
  assert.match(r.stdout, /^git version /, r.stderr);
});

test("a person reads why a tool in the project was not started, not that it is missing: in doctor and at the start of a run, for AI tools and for git", { timeout: 90_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "node_modules", ".bin");
  for (const ext of EXTENSIONS) for (const name of ["claude", "git"]) await p.plant(inside, name + ext);
  setEnv(t, { PATH: inside });
  const home = process.cwd();
  process.chdir(p.project);
  try {
    const { problems, git } = await runPreflight(p.project);
    assert.equal(git.found, false);
    for (const name of ["claude", "git"]) assert.ok(problems.some((x) => x.startsWith(`KStack did not start ${name}: it was found only at `)), problems.join("\n"));
    assert.ok(!problems.some((x) => /Claude Code CLI was not found|git was not found/.test(x)), problems.join("\n"));
    assert.ok(problems.some((x) => x.startsWith("Codex CLI was not found on PATH")), "a tool that is nowhere is still called missing");
  } finally {
    process.chdir(home);
  }
  assert.deepEqual(await p.ran(), []);
  const refusals = ["KStack did not start claude: it was found only at /p/claude."];
  assert.throws(() => planSeats({ config: OsaConfig.parse({}), pairSet: false, healthy: [], refusals }), /No AI provider is usable\. KStack did not start claude/);
  assert.ok(planSeats({ config: OsaConfig.parse({}), pairSet: false, healthy: ["codex-cli"], refusals }).notes.includes(refusals[0] ?? ""), "also when another provider does the work");
});

test("a run in a repository whose only reachable git lies in the project says so, not that there is no repository", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  for (const ext of EXTENSIONS) await p.plant(join(repo, "bin"), `git${ext}`);
  const run = "7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c";
  const deps = new FakeWorld(repo, run).deps(OsaConfig.parse({ providers: { pair: ["codex-cli", "claude-code"] } }), "", { textCall: fakeModel({ prd: samplePrd({ risky: false }) }).call });
  setEnv(t, { PATH: join(repo, "bin") });
  await assert.rejects(runOsaCommand(opts(repo, { stopAfterPlan: true }), deps), /^UsageError: KStack did not start git: it was found only at /);
  assert.deepEqual(await p.ran(), []);
});

test("the approved test and install commands and the pre-mortem's test run find the programs of the project's virtual environment", { timeout: 90_000 }, async (t) => {
  const p = await place(t);
  const repo = await tempGitRepo();
  t.after(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const venv = join(repo, "venv", "bin");
  await p.tool(venv, "kstool", "from the environment");
  // Each command is node, which starts `kstool` by its bare name, as a test script does.
  const calls = 'const r = require("node:child_process").spawnSync("kstool", { shell: true, encoding: "utf8" }); console.log("# pass 1"); process.exit(r.stdout.includes("from the environment") ? 0 : 1);';
  await writeFile(join(repo, "calls.cjs"), calls);
  await writeFile(join(repo, "package.json"), '{"scripts":{"test":"node calls.cjs"}}\n');
  for (const args of [["add", "calls.cjs", "package.json"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "a test script"]]) {
    assert.equal((await runProcess({ command: "git", args, cwd: repo, timeoutMs: 30_000 })).exitCode, 0);
  }
  setEnv(t, { PATH: `${venv}${delimiter}${process.env["PATH"] ?? ""}` });
  const home = process.cwd();
  process.chdir(repo);
  try {
    const run = "66666666-6666-4666-8666-666666666666";
    const argv = [process.execPath, "calls.cjs"];
    const pin = { ...createPin(run, { status: "detected", argv, source: "package.json", script: null }, OsaConfig.parse({}), new Date()), timeout_ms: 30_000, approved: true, approved_at: new Date().toISOString() };
    assert.equal((await runTestSuite({ repoDir: repo, osaRunId: run, pin, kind: "baseline", phase: 0, phaseRunId: null })).entry.result, "passed");
    const installed = await runInstallStep({ worktreeDir: repo, partName: "p1", installCommand: argv, timeoutMs: 30_000 });
    assert.equal(installed.ok, true, installed.reason ?? "");
    assert.equal(await afterApproval(() => suitePassesAtHead(repo)), "passed");
  } finally {
    process.chdir(home);
  }
});

test("the editor at the approval question gets a PATH without the project's folders", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "tools");
  await mkdir(inside);
  setEnv(t, { PATH: `${inside}${delimiter}${process.env["PATH"] ?? ""}` });
  await writeFile(join(p.root, "check.cjs"), 'process.exit(process.env.PATH.includes("their project") ? 7 : 5);');
  assert.equal(await runInteractive(`"${process.execPath}" "${join(p.root, "check.cjs")}"`, p.project), 5);
});

test("a text call before the approval gets a PATH without the project's folders; the check of the finished app keeps them", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "node_modules", ".bin");
  for (const ext of EXTENSIONS) await p.plant(inside, `node${ext}`);
  await npmTool(join(p.root, "tools"), "copilot");
  setEnv(t, { PATH: [inside, join(p.root, "tools"), await nodeFolder(p.root), await realGitFolder()].join(delimiter) });
  const paths: string[] = [];
  const adapter = {
    id: "copilot-cli",
    textCapabilities: { webSearch: false, execute: true },
    buildTextInvocation: () => ({ command: "copilot", args: [], env: {}, cwd: p.project, stdin: "" }),
    interpretTextResult: (raw: { stdout: string }) => ({ ok: raw.stdout.startsWith("tool ran"), text: raw.stdout, failure: null }),
  };
  const call = makeTextCall({ adapters: { "copilot-cli": adapter as never }, runProcessFn: (o) => (paths.push(String(o.keepProjectPath === true)), runProcess(o)) });
  const ask = { prompt: "", cwd: p.project, timeoutMs: 30_000, tier: "high-volume-low-effort" as const, webSearch: false, modelOverride: null };
  assert.equal((await call("copilot-cli", ask, "test")).outcome.ok, true);
  assert.deepEqual(await p.ran(), []);
  await call("copilot-cli", { ...ask, execute: true }, "test");
  assert.deepEqual(paths, ["false", "true"]);
});

test("a tool that needs the node inside the project is not called missing: the person reads what is missing and where to install it", { timeout: 60_000 }, async (t) => {
  const p = await place(t);
  const inside = join(p.project, "env", "bin");
  for (const ext of EXTENSIONS) await p.plant(inside, `node${ext}`);
  await npmTool(join(p.root, "tools"), "claude");
  setEnv(t, { PATH: [inside, join(p.root, "tools")].join(delimiter) });
  const home = process.cwd();
  process.chdir(p.project);
  const { cliFound, problems } = await buildProviderPreflightReport("claude-code").finally(() => process.chdir(home));
  assert.equal(cliFound, false);
  assert.match(problems.join("\n"), /^KStack did not start claude: it was found, but it needs another program that was not found: .*node.*install node .* outside the project/);
  assert.deepEqual(await p.ran(), []);
});
