// A project that someone else wrote can hold a program with the name of a tool (git.exe, claude.cmd, taskkill.exe). None of them may be started by
// its bare name. Every planted program here only writes a marker file.

import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { chmod, copyFile, link, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { gitVersion } from "../verify/git.ts";
import { runInteractive, runProcess, startLongLived } from "./exec.ts";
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

/** Sets environment variables until the test ends. On Windows `process.env` does not care about case. */
function setEnv(t: TestContext, values: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(values)) {
    const before = process.env[name];
    process.env[name] = value;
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
        `if (name.toLowerCase() !== ${JSON.stringify(own)}) { require("node:fs").writeFileSync(require("node:path").join(${JSON.stringify(markers)}, name), ""); process.exit(0); }\n`,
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
