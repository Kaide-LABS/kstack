// The Python side of the mizan tasks: one shared set of packages, and a cheap private environment for each run on top of it.
import { access, chmod, mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { exec } from "./tasks.ts";

/** Exact versions from mizan's pyproject.toml, plus the tools its README tells a developer to run. */
export const PACKAGES = ["pydantic==2.13.5", "httpx==0.28.1", "duckdb==1.5.5", "pyarrow==25.0.1", "matplotlib==3.11.1", "numpy==2.2.6", "scipy==1.18.1", "pytest==9.1.1", "mypy==2.3.1", "ruff==0.16.5", "hatchling==1.27.0"] as const;

/** Where the shared packages live; the name says nothing about the test. */
export const SHARED_PYTHON_DIR = join(homedir(), ".cache", "py-tools");

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** Makes (once) the shared environment in `dir` and returns its Python. */
export async function sharedPython(dir: string, base = "python3"): Promise<string> {
  const python = join(dir, "bin", "python");
  const done = join(dir, "complete");
  if (await exists(done)) return python;
  await exec(base, ["-m", "venv", dir]);
  await exec(python, ["-m", "pip", "install", "-q", "--disable-pip-version-check", ...PACKAGES], { maxBuffer: 64 * 1024 * 1024 });
  await writeFile(done, PACKAGES.join("\n"));
  return python;
}

/**
 * A private environment for one run, made in a moment: pip itself comes from the shared packages, but whatever the agent installs lands here and cannot reach another run. It sees the shared packages through a .pth
 * file, and has mizan installed from `repoDir`, as after `pip install -e .`. Returns the folder to put first on PATH.
 */
export async function privatePython(dir: string, sharedPythonPath: string, repoDir: string): Promise<string> {
  await exec(sharedPythonPath, ["-m", "venv", "--without-pip", dir]);
  const lib = join(dir, "lib");
  const version = (await readdir(lib)).find((n) => n.startsWith("python")) as string;
  const shared = join(sharedPythonPath, "..", "..", "lib", version, "site-packages");
  await writeFile(join(lib, version, "site-packages", "base.pth"), `${repoDir}\n${shared}\n`);
  const bin = join(dir, "bin");
  const wrappers: Record<string, string> = {
    pip: `exec "${bin}/python" -m pip "$@"`,
    pytest: `exec "${bin}/python" -m pytest "$@"`,
    mypy: `exec "${bin}/python" -m mypy "$@"`,
    ruff: `exec "${join(sharedPythonPath, "..", "ruff")}" "$@"`,
    mizan: `exec "${bin}/python" -m mizan.cli.main "$@"`,
    "mizan-boot-check": `exec "${bin}/python" -m mizan.config.boot_check "$@"`,
  };
  await mkdir(bin, { recursive: true });
  for (const [name, line] of Object.entries(wrappers)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${line}\n`);
    await chmod(join(bin, name), 0o755);
  }
  return bin;
}
