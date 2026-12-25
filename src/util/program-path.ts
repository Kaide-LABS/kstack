// Which file a bare program name stands for, decided by KStack and not by the system. Windows looks in the working folder before PATH, and every
// system follows a PATH entry that is empty, "." or relative into the working folder. That folder is the project, which somebody else may have
// written: a git.exe or claude.cmd in it must not run. So a name is looked up only in PATH folders with a full path that lie outside the project,
// and src/util/exec.ts starts the file that was found by its full path.

import { accessSync, constants, existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const WINDOWS = process.platform === "win32";
/** What POSIX systems search when PATH is not set. */
const DEFAULT_PATH = WINDOWS ? "" : "/usr/bin:/bin";
/** Tells cmd.exe, Node and others not to look in the working folder. Its value does not matter. */
const NO_CURRENT_DIRECTORY = "NoDefaultCurrentDirectoryInExePath";

type Env = Readonly<Record<string, string | undefined>>;

/** `name` in `env`; Windows ignores the case, and of several spellings Node hands the first in sorted order to the child. */
function envValue(env: Env, name: string): string | undefined {
  if (!WINDOWS) return env[name];
  const key = Object.keys(env).sort().find((k) => k.toUpperCase() === name && env[k] !== undefined);
  return key === undefined ? undefined : env[key];
}

const pathOf = (env: Env): string => envValue(env, "PATH") ?? (WINDOWS ? process.env["PATH"] : undefined) ?? DEFAULT_PATH;

/** The PATH entries as written. On Windows an entry may stand in quotes and then hold a `;`. */
const entriesOf = (path: string): string[] => (WINDOWS ? (path.match(/(?:"[^"]*"|[^;"])+/g) ?? []) : path.split(delimiter));

const folderOf = (entry: string): string => (WINDOWS ? entry.replaceAll('"', "").trim() : entry);

/** A full path: on Windows with a drive or a server, because `\tools` and `C:tools` depend on the current drive and folder. */
export const isFullPath = (folder: string): boolean => (WINDOWS ? /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder) : isAbsolute(folder));

function isProgram(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (!WINDOWS) accessSync(file, constants.X_OK);
    return true;
  } catch (err) {
    // An app execution alias (tools from the Microsoft Store, winget): Windows starts it, but nobody may open it, so only lstat can look at it.
    if (!WINDOWS || (err as NodeJS.ErrnoException).code !== "EACCES") return false;
    try {
      return !lstatSync(file).isDirectory();
    } catch {
      return false;
    }
  }
}

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** The person's home folder with its links resolved, or null for an account without one (some containers), where Node throws or gives an empty name. */
function realHome(): string | null {
  try {
    const home = homedir();
    return home === "" ? null : real(home);
  } catch {
    return null;
  }
}

/** The outermost Git repository around `folder`, or null. One that holds the home folder (a person's dotfiles) is not a project. */
function projectAround(folder: string): string | null {
  const home = realHome();
  let found: string | null = null;
  for (let dir = resolve(folder); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git")) && (home === null || !isInside(home, real(dir)))) found = dir;
    if (dirname(dir) === dir) return found;
  }
}

/** The folder KStack was started in, or `/` when it is gone: a server may outlive it. */
function startFolder(): string {
  try {
    return process.cwd();
  } catch {
    return "/";
  }
}

/**
 * Says of a PATH folder whether a program may be taken from it: it is a full path, and it lies outside the projects around `cwd` and around the folder
 * KStack was started in. Both are also looked at with their links resolved: a project opened through a link still belongs to its repository.
 */
export function trustedFolders(cwd: string): (folder: string) => boolean {
  const starts = new Set([cwd, startFolder()].flatMap((f) => [resolve(f), real(f)]));
  const projects = [...starts].map(projectAround).filter((p) => p !== null);
  return (folder) => isFullPath(folder) && !projects.some((p) => isInside(resolve(folder), p) || isInside(real(folder), real(p)));
}

/** What {@link findProgram} found: the file to start, or why a file of that name is not started, or null when there is none. */
export type FoundProgram = { readonly path: string } | { readonly refusal: string } | null;

export interface FindOptions {
  /** The folder the program is started in. */
  readonly cwd: string;
  readonly env: Env;
  /** Which PATH folders count ({@link trustedFolders}); all of them for the project's own command, which the person approved (a virtual environment). */
  readonly trusted: (folder: string) => boolean;
  /** Windows: also find `.cmd`, `.bat` and the rest of PATHEXT, which only cmd.exe can start. */
  readonly shims: boolean;
}

/** How every refusal begins, see {@link isRefusal}. */
const REFUSED = "KStack did not start ";

export const refusalOf = (name: string, why: string): string => `${REFUSED}${name}: ${why}`;

/** Whether `text` says why KStack did not start a program it found. A person must read that text, not "not found": the tool may well be on PATH. */
export const isRefusal = (text: string): boolean => text.startsWith(REFUSED);

/** Looks up a bare program name. On Windows an .exe or .com anywhere on PATH comes before a `.cmd`, as it always did here. */
export function findProgram(name: string, o: FindOptions): FoundProgram {
  const native = !WINDOWS ? [""] : [...(/\.(?:exe|com|cmd|bat)$/i.test(name) ? [""] : []), ".com", ".exe"];
  const others = WINDOWS && o.shims ? (envValue(o.env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "") : [];
  const folders = entriesOf(pathOf(o.env)).map(folderOf);
  let refusal: string | null = null;
  for (const extensions of [native, others]) {
    // The system would look in the working folder first on Windows, so a program there is worth a word when there is no other.
    for (const [i, folder] of [...(WINDOWS ? ["."] : []), ...folders].entries()) {
      for (const ext of extensions) {
        const file = resolve(o.cwd, folder, name + ext);
        if (!isProgram(file)) continue;
        if ((WINDOWS && i === 0) || !o.trusted(folder)) {
          refusal ??=
            refusalOf(
              name,
              `it was found only at ${file}, which is inside the project or reached through a PATH entry that is not a full path. ` +
                `A project can hold a harmful program under that name. Install ${name} outside the project and put the full path of its folder on PATH.`,
            );
        } else if (WINDOWS && file.includes("%") && !/\.(?:exe|com)$/i.test(file)) {
          // cmd.exe would read `%name%` in the path as a variable, and no quoting stops that.
          refusal ??= refusalOf(name, `it was found only at ${file}, and Windows cannot safely start such a file from a folder with "%" in its name. Install ${name} in a folder without "%".`);
        } else return { path: file };
      }
    }
  }
  return refusal === null ? null : { refusal };
}

/**
 * The environment of a child: PATH with only the entries that `keep` accepts, and on Windows the setting that keeps the child (cmd.exe, a provider CLI
 * that starts git) from looking in the working folder. Undefined means "inherit", as for spawn.
 */
export function childEnvironment(env: Readonly<Record<string, string>> | undefined, keep: (folder: string) => boolean): Readonly<Record<string, string>> | undefined {
  const from: Env = env ?? process.env;
  const path = pathOf(from);
  const kept = entriesOf(path).filter((e) => keep(folderOf(e))).join(delimiter) || DEFAULT_PATH;
  if (!WINDOWS && kept === path) return env;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(from)) if (v !== undefined && !(WINDOWS && k.toUpperCase() === "PATH")) out[k] = v;
  return { ...out, PATH: kept, ...(WINDOWS ? { [NO_CURRENT_DIRECTORY]: "1" } : {}) };
}

/** A program of Windows itself, by its full path. */
export const windowsProgram = (name: string): string => join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", name);
