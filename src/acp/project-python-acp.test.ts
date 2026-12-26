// A project that keeps its libraries in its own .venv, played through the real `acp` process with fake AI tools and real Python: KStack runs the approved test
// command with that Python, and says what the tests showed.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TEST_MS, approve, git, go, repo, say, startAgent } from "./client-kit.test.ts";
import type { FakeScenario } from "./fakes.test.ts";

const PYTHON = process.platform === "win32" ? "python" : "python3";
const hasPytest = (() => {
  try {
    execFileSync(PYTHON, ["-c", "import pytest"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

/** A `.venv` in `dir` that holds `kstack_fixture_lib`. It sees the computer's libraries too, so that pytest need not be installed again. */
export function venvWithLibrary(dir: string): void {
  execFileSync(PYTHON, ["-m", "venv", "--without-pip", "--system-site-packages", join(dir, ".venv")]);
  const python = join(dir, ".venv", ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]));
  execFileSync(python, ["-c", "import pathlib, sysconfig; pathlib.Path(sysconfig.get_paths()['purelib'], 'kstack_fixture_lib.py').write_text('')"]);
  // Python before 3.13 does not hide the .venv from git by itself; every run here is like that.
  rmSync(join(dir, ".venv", ".gitignore"), { force: true });
}

async function project(existing: boolean, runner: "unittest" | "pytest"): Promise<string> {
  const dir = await repo();
  if (existing) {
    await writeFile(join(dir, "test_existing.py"), "import unittest\n\nimport kstack_fixture_lib\n\n\nclass ExistingTest(unittest.TestCase):\n    def test_holds(self):\n        self.assertTrue(kstack_fixture_lib)\n");
    if (runner === "pytest") await writeFile(join(dir, "pytest.ini"), "[pytest]\n");
    await writeFile(join(dir, ".gitignore"), ".venv\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "an existing project");
  }
  venvWithLibrary(dir);
  return dir;
}

async function build(scenario: Omit<FakeScenario, "dir">, dir: string): Promise<{ gate: string; end: string; prompts: { dir: string; prompt: string }[] }> {
  const h = await startAgent(scenario);
  try {
    const id = await h.open(dir);
    await say(h, id, "a small command line tool that counts the words in a text file and prints the total");
    const gate = (await go(h, id)).text;
    const end = (await approve(h, id)).text;
    const prompts = (await readFile(join(h.dir, "prompts.txt"), "utf8")).trim().split("\n").map((l) => JSON.parse(l) as { dir: string; prompt: string });
    return { gate, end, prompts };
  } finally {
    await h.stop();
  }
}

for (const runner of ["unittest", "pytest"] as const) {
  for (const existing of [false, true]) {
    const kind = `${existing ? "an existing" : "a new"} project, ${runner}`;
    const options = { timeout: TEST_MS, skip: runner === "pytest" && !hasPytest ? "pytest is not installed here" : false };
    const scenario: Omit<FakeScenario, "dir"> = { fresh: true, library: true, ...(runner === "pytest" ? { runner } : {}) };

    test(`${kind}, with its library in .venv: its tests pass, and the approved command is unchanged`, options, async () => {
      const { gate, end } = await build(scenario, await project(existing, runner));
      assert.match(gate, new RegExp(`(?:KStack will run on this computer:|\\*\\*Test command:\\*\\*)[^\\n]*python3? -m ${runner}\\b`));
      assert.doesNotMatch(gate, /\.venv/);
      assert.match(end, /## Finished[\s\S]*Its tests passed/);
    });

    test(`${kind}, with its library in .venv: a red test still stops the build`, options, async () => {
      const { end } = await build({ ...scenario, fresh: "failing" }, await project(existing, runner));
      assert.match(end, /## Stopped before the end\n\nThe project's tests did not pass/);
    });
  }
}

test("a build in two parts: each builder is told where the project's Python is, because its copy has none", { timeout: TEST_MS }, async () => {
  const dir = await repo();
  // As a real project does: without it git sees the .venv of an older Python, and KStack does not join parts over changes that are not committed.
  await writeFile(join(dir, ".gitignore"), ".venv\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "ignore .venv");
  venvWithLibrary(dir);
  const { end, prompts } = await build({ parts: true }, dir);
  assert.match(end, /## Finished/);
  const inCopies = prompts.filter((p) => !p.dir.startsWith(dir));
  assert.ok(inCopies.length >= 2, "two builders worked in copies");
  for (const p of inCopies) assert.ok(p.prompt.includes(`The project's libraries are installed in "${join(dir, ".venv")}"`), p.prompt.slice(-600));
  for (const p of prompts.filter((x) => x.dir === dir)) assert.doesNotMatch(p.prompt, /copy of the project without its Python/, "the project's own folder has its .venv");
});
