// Which test files hold the failed tests, when that is certain: Node loads every test file it is given, also those in which no test matches the wanted name,
// and a file that is loaded for nothing may never end (its `after()` runs before its `before()` has finished starting a server). Read-only.

import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FailedTest, NodeTestCall } from "./failed-tests.ts";

const MAX_FILES = 20_000;
const MAX_BYTES = 2_000_000;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

/** The files `node --test` looks for when it is given none. */
const NODE_TEST_FILES = /(?:^|\/)(?:test\/(?:.*\/)?[^/]+|[^/]*[.\-_]test|test-[^/]*|test)\.[cm]?[jt]s$/;

/** A glob as a regular expression over a path with `/`; null for the rarer forms, which are then not judged. Pure. */
export function globPattern(glob: string): RegExp | null {
  if (/[?*+@!]\(|^!/.test(glob)) return null;
  let out = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] as string;
    if (c === "*") {
      if (glob[i + 1] !== "*") out += "[^/]*";
      else if (glob[i + 2] === "/") {
        out += "(?:[^/]+/)*";
        i += 2;
      } else {
        out += ".*";
        i += 1;
      }
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close === -1) return null;
      out += `[${glob.slice(i + 1, close).replace(/^!/, "^").replace(/[\\[]/g, "\\$&")}]`;
      i = close;
    } else if (c === "{") {
      out += "(?:";
      braces += 1;
    } else if (c === "}" && braces > 0) {
      out += ")";
      braces -= 1;
    } else if (c === "," && braces > 0) out += "|";
    else out += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  try {
    return braces === 0 ? new RegExp(`^${out}$`) : null;
  } catch {
    return null;
  }
}

/** Whether the command itself runs `file` as a test file. */
function isGiven(file: string, patterns: readonly string[], windows: boolean): boolean {
  if (patterns.length === 0) return NODE_TEST_FILES.test(file);
  return patterns.some((given) => {
    const p = (windows ? given.replace(/\\/g, "/") : given).replace(/^(?:\.\/)+/, "").replace(/\/+$/, "");
    return p === file || (!/[*?{[]/.test(p) && file.startsWith(`${p}/`)) || globPattern(p)?.test(file) === true;
  });
}

/** Whether another script of the project names one of `files` in an import: then a failed test in it may have run as part of that other file. True also when nobody can tell. */
async function mayBeImported(root: string, files: readonly string[]): Promise<boolean> {
  const names = files.map((f) => basename(f, extname(f)));
  if (names.includes("index")) return true;
  const escaped = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const named = new RegExp(`["'\`][^"'\`\\n]*[\\\\/](?:${escaped.join("|")})(?:\\.[cm]?[jt]sx?)?["'\`]`);
  const scripts: string[] = [];
  const folders = [root];
  for (let folder; (folder = folders.pop()) !== undefined; ) {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !entry.name.startsWith(".")) folders.push(path);
      } else if (SCRIPT_FILE.test(entry.name)) scripts.push(path);
    }
    if (scripts.length > MAX_FILES) return true;
  }
  const own = new Set(files.map((f) => join(root, f)));
  for (let i = 0; i < scripts.length; i += 32) {
    const hits = await Promise.all(scripts.slice(i, i + 32).map(async (path) => {
      if (files.length === 1 && own.has(path)) return false;
      return (await stat(path)).size <= MAX_BYTES && named.test(await readFile(path, "utf8"));
    }));
    if (hits.includes(true)) return true;
  }
  return false;
}

/** A path as Node must be given it: it reads every file argument as a glob. */
const asGlob = (file: string): string => file.replace(/[*?[{(]/g, "[$&]");

/**
 * The test files that hold `tests`, relative to the project and ready to be given to `node --test`; null unless every one is certain: the output says where the
 * test stands, the command runs that file itself, and no other file of the project brings it in.
 */
export async function filesOfFailedTests(repoDir: string, tests: readonly FailedTest[], call: NodeTestCall, windows = process.platform === "win32"): Promise<string[] | null> {
  try {
    const root = await realpath(repoDir);
    const files = new Set<string>();
    for (const { file } of tests) {
      if (file === null) return null;
      const real = await realpath(resolve(root, file.startsWith("file:") ? fileURLToPath(file) : file));
      const inside = relative(root, real);
      const path = windows ? inside.replace(/\\/g, "/") : inside;
      if (isAbsolute(inside) || /^(?:\.\.(?:\/|$)|[-!])|\\|(?:^|\/)node_modules\//.test(path) || !isGiven(path, call.patterns, windows)) return null;
      files.add(path);
    }
    if (files.size === 0 || (await mayBeImported(root, [...files]))) return null;
    return [...files].map(asGlob);
  } catch {
    return null;
  }
}
