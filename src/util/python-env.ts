// The project's own Python: the `.venv` or `venv` in the project's folder, where its libraries are installed. KStack runs the approved test command with it,
// as `activate` would: its programs first on PATH and VIRTUAL_ENV set, for that command only. The command itself stays word for word the same.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface PythonEnvironment {
  /** The environment's folder, as a full path. */
  readonly folder: string;
  /** Its programs: `bin`, or `Scripts` on Windows. */
  readonly bin: string;
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isFile(), () => false);
}

/** Whether `child`, with its links resolved, lies under `parent`. */
async function liesIn(child: string, parent: string): Promise<boolean> {
  try {
    const rel = relative(await realpath(parent), await realpath(child));
    return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  } catch {
    return false;
  }
}

/**
 * The Python environment of the project in `dir`, or null. A folder that is a link out of the project is not the project's, and one without a Python is not
 * an environment. The Python inside may well be a link to the computer's: that is how `python -m venv` makes it.
 */
export async function pythonEnvironment(dir: string, platform: NodeJS.Platform = process.platform): Promise<PythonEnvironment | null> {
  const windows = platform === "win32";
  for (const name of [".venv", "venv"]) {
    const folder = resolve(dir, name);
    const bin = join(folder, windows ? "Scripts" : "bin");
    if (!(await liesIn(folder, dir)) || !(await liesIn(bin, folder))) continue;
    for (const python of windows ? ["python.exe"] : ["python", "python3"]) {
      if (await isFile(join(bin, python))) return { folder, bin };
    }
  }
  return null;
}

/** `env` as it is after `activate`. Windows reads the names of variables without regard to case (PATH is usually `Path` there). Pure. */
export function activated(env: Readonly<Record<string, string>>, python: PythonEnvironment | null, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = { ...env };
  if (python === null) return out;
  const windows = platform === "win32";
  // Of several spellings Node hands the first in sorted order to the child.
  const spellings = (name: string): string[] => Object.keys(out).filter((k) => (windows ? k.toUpperCase() === name : k === name)).sort();
  const paths = spellings("PATH");
  const [pathName = "PATH"] = paths;
  const path = out[pathName] ?? (windows ? "" : "/usr/bin:/bin");
  for (const k of [...paths, ...spellings("VIRTUAL_ENV"), ...spellings("PYTHONHOME")]) delete out[k];
  out[pathName] = path === "" ? python.bin : `${python.bin}${windows ? ";" : ":"}${path}`;
  out["VIRTUAL_ENV"] = python.folder;
  return out;
}
