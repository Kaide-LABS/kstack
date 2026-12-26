// The project's own .venv (src/util/python-env.ts) and libraries that are installed nowhere (listed-libraries.ts): what the approved command runs with, and
// when KStack cannot say instead of calling the tests failed. Real Python, unittest, pytest and node.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { OsaConfig } from "../domain/osa-config.ts";
import { activated, pythonEnvironment } from "../util/python-env.ts";
import { tempGitRepo } from "./fixtures.test.ts";
import { listedLibraries } from "./listed-libraries.ts";
import { createPin, type TestCommandPin } from "./test-command.ts";
import { runTestSuite, type SuiteRunEntry } from "./test-runner.ts";
import { readTestRun } from "./tests-passed.ts";

type Ctx = { after: (fn: () => Promise<void>) => void };
const PYTHON = process.platform === "win32" ? "python" : "python3";
const hasPytest = (() => {
  try {
    execFileSync(PYTHON, ["-c", "import pytest"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function folder(t: Ctx): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kstack-python-")));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), text);
  }
}

test("activate: the environment's programs come first on PATH and VIRTUAL_ENV is set; on Windows the variable may be called Path", () => {
  const python = { folder: "C:\\p\\.venv", bin: "C:\\p\\.venv\\Scripts" };
  assert.deepEqual(activated({ Path: "C:\\Windows", PythonHome: "C:\\py", virtual_env: "C:\\other", A: "1" }, python, "win32"), { A: "1", Path: `${python.bin};C:\\Windows`, VIRTUAL_ENV: python.folder });
  assert.deepEqual(activated({ PATH: "C:\\Windows" }, python, "win32"), { PATH: `${python.bin};C:\\Windows`, VIRTUAL_ENV: python.folder });
  // Both spellings: the one Node would hand to the child is the one kept.
  assert.deepEqual(activated({ Path: "second", PATH: "first" }, python, "win32"), { PATH: `${python.bin};first`, VIRTUAL_ENV: python.folder });
  const posix = { folder: "/p/venv", bin: "/p/venv/bin" };
  assert.deepEqual(activated({ PATH: "/usr/bin", Path: "kept", PYTHONHOME: "/x" }, posix, "linux"), { PATH: "/p/venv/bin:/usr/bin", Path: "kept", VIRTUAL_ENV: "/p/venv" });
  assert.deepEqual(activated({ PATH: "/usr/bin" }, null, "linux"), { PATH: "/usr/bin" });
});

test("only a .venv or venv that lies in the project and holds a Python counts; Windows keeps it in Scripts", async (t) => {
  const dir = await folder(t);
  assert.equal(await pythonEnvironment(dir), null);
  await put(dir, { ".venv/bin/pip": "", ".venv/Scripts/pip.exe": "" });
  assert.equal(await pythonEnvironment(dir, "linux"), null, "no Python in it");
  assert.equal(await pythonEnvironment(dir, "win32"), null);
  await put(dir, { "venv/Scripts/python.exe": "" });
  assert.deepEqual(await pythonEnvironment(dir, "win32"), { folder: join(dir, "venv"), bin: join(dir, "venv", "Scripts") });
  await put(dir, { ".venv/bin/python3": "" });
  assert.deepEqual(await pythonEnvironment(dir, "linux"), { folder: join(dir, ".venv"), bin: join(dir, ".venv", "bin") });

  const outside = await folder(t);
  await put(outside, { "bin/python": "", "Scripts/python.exe": "" });
  const linked = await folder(t);
  await symlink(outside, join(linked, ".venv"), "junction");
  assert.equal(await pythonEnvironment(linked), null, "a link that leads out of the project");
  await mkdir(join(linked, "venv"));
  await symlink(join(outside, process.platform === "win32" ? "Scripts" : "bin"), join(linked, "venv", process.platform === "win32" ? "Scripts" : "bin"), "junction");
  assert.equal(await pythonEnvironment(linked), null, "its programs lead out of the project");
});

async function runIn(t: Ctx, argv: string[], files: Record<string, string>): Promise<SuiteRunEntry> {
  const dir = await tempGitRepo("kstack-python-repo-");
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await put(dir, files);
  const pin: TestCommandPin = { ...createPin("66666666-6666-4666-8666-666666666666", { status: "configured", argv, source: "config", script: null }, OsaConfig.parse({}), new Date()), approved: true, approved_at: new Date().toISOString() };
  return (await runTestSuite({ repoDir: dir, osaRunId: pin.run_id, pin, kind: "phase", phase: 1, phaseRunId: null })).entry;
}

const unittestFile = (body: string, top = ""): string => `import unittest\n${top}\n\nclass T(unittest.TestCase):\n    def test_x(self):\n        ${body}\n`;
const NOT_INSTALLED = (name: string): string => `the library \`${name}\`, which the project lists as a dependency, is not installed where the tests ran`;

for (const [runner, argv, skip] of [["unittest", [PYTHON, "-m", "unittest"], false], ["pytest", [PYTHON, "-m", "pytest", "-q"], !hasPytest]] as const) {
  const options = { timeout: 120_000, skip };

  test(`${runner}: a listed library that is installed nowhere is "cannot say", with its name, wherever it is imported`, options, async (t) => {
    const entry = await runIn(t, [...argv], {
      "requirements.txt": "# needed\nkstack-nowhere-lib>=1.0\n",
      "test_top.py": unittestFile("pass", "import kstack_nowhere_lib"),
      ...(runner === "unittest" ? { "test_inside.py": unittestFile("import kstack_nowhere_lib"), "test_fine.py": unittestFile("pass") } : {}),
    });
    assert.equal(entry.result, "could_not_start", JSON.stringify(entry));
    assert.equal(entry.note, NOT_INSTALLED("kstack_nowhere_lib"));
  });

  test(`${runner}: a missing module of the project itself, one nobody lists, and a red test beside a missing library are failed tests`, options, async (t) => {
    const listed = { "pyproject.toml": '[project]\nname = "wordtool"\nversion = "1"\ndependencies = [\n  "kstack-nowhere-lib[extra]>=1",\n  "wordtool-helpers",\n]\n' };
    for (const files of [
      { ...listed, "test_a.py": unittestFile("pass", "import wordtool") },
      { ...listed, "test_a.py": unittestFile("pass", "import mymodule_not_written") },
      { ...listed, "wordtool_helpers/other.py": "", "test_a.py": unittestFile("pass", "import wordtool_helpers.gone") },
      { "test_a.py": unittestFile("pass", "import kstack_nowhere_lib") },
      { ...listed, "test_a.py": unittestFile("pass", "import kstack_nowhere_lib"), "test_b.py": unittestFile("self.assertEqual(1, 2)") },
      // pytest stops at the first file it cannot import, so the red test stands in the same run only when the library is asked for inside a test.
      { ...listed, "test_a.py": unittestFile("import kstack_nowhere_lib"), "test_b.py": unittestFile("self.assertEqual(1, 2)") },
    ]) {
      if (runner === "pytest" && files["test_a.py"]?.includes("\nimport kstack_nowhere_lib\n") === true && "test_b.py" in files) continue;
      const entry = await runIn(t, [...argv], files);
      assert.equal(entry.result, "failed", JSON.stringify(files));
    }
  });
}

test("node: a listed package that is installed nowhere is \"cannot say\"; a missing file of the project, or a red test beside it, is failed", { timeout: 120_000 }, async (t) => {
  const pkg = { "package.json": JSON.stringify({ dependencies: { "kstack-nowhere-pkg": "^1", "@kstack/nowhere": "1" } }) };
  const missing = { "a.test.js": "require('kstack-nowhere-pkg');\n", "b.test.mjs": "import '@kstack/nowhere/sub';\n", "c.test.js": "require('node:test')('later', async () => { await import('kstack-nowhere-pkg') });\n" };
  for (const reporter of ["tap", "spec"]) {
    const argv = ["node", "--test", `--test-reporter=${reporter}`];
    const entry = await runIn(t, argv, { ...pkg, ...missing });
    assert.equal(entry.result, "could_not_start", `${reporter} ${JSON.stringify(entry)}`);
    assert.match(entry.note ?? "", /the library `(?:kstack-nowhere-pkg|@kstack\/nowhere[^`]*)`/);
    assert.equal((await runIn(t, argv, { ...pkg, ...missing, "d.test.js": "require('node:test')('red', () => require('node:assert').equal(1, 2));\n" })).result, "failed", reporter);
    assert.equal((await runIn(t, argv, { ...pkg, "a.test.js": "require('./not-written');\n" })).result, "failed", reporter);
  }
  assert.equal((await runIn(t, ["node", "a.js"], { ...pkg, "a.js": "require('kstack-nowhere-pkg');\n" })).result, "could_not_start", "a plain script");
  assert.equal((await runIn(t, ["node", "a.js"], { ...pkg, "a.js": "require('kstack-nowhere-pkg');\n", "node_modules/kstack-nowhere-pkg/package.json": '{"main":"gone.js"}' })).result, "failed", "it is installed: something else is wrong");
});

test("names: the module of a listed library may be called otherwise, and jest's report of one is read", async (t) => {
  const dir = await folder(t);
  await put(dir, {
    "requirements-dev.txt": "-r requirements.txt\n-e .\nPyYAML\npython-dateutil==2.9\n",
    "pyproject.toml": "[tool.poetry.dependencies]\npython = \"^3.12\"\nPillow = \"*\"\n",
    "src/requests/x.py": "",
    "requirements.txt": "requests\n",
    "package.json": JSON.stringify({ name: "me", devDependencies: { vitest: "1", sibling: "workspace:*" } }),
  });
  const is = await listedLibraries(dir);
  for (const name of ["yaml", "dateutil", "PIL"]) assert.ok(is(name, "python"), name);
  for (const name of ["requests", "python", "os"]) assert.ok(!is(name, "python"), name);
  assert.ok(!is("sibling", "node"));
  const jest = "  ● Test suite failed to run\n\n    Cannot find module 'vitest' from 'a.test.js'\n\nTest Suites: 1 failed, 1 passed, 2 total\nTests:       3 passed, 3 total\n";
  assert.deepEqual(readTestRun(jest, 1, is), { result: "could_not_start", skipped: 0, missing: "vitest", library: true });
  assert.equal(readTestRun(jest, 1).result, "failed", "without the project's list");
});
