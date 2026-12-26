// The test command of a project that has none yet, named by the spec. It is the one place a model-written text becomes something KStack runs, so only a
// known test runner in a plain form is taken: no shell, no install, no script whose text is written later, no path outside the project. The person sees it
// at the approval stop, it is bound to that approval with the rest of the spec, and it is run from the saved, approved form only.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { showHidden } from "../util/hidden-meaning.ts";
import { repoRelToAbs } from "../util/paths.ts";

export type NamedTestCommand = { readonly argv: string[] } | { readonly reason: string };

const PYTHON = process.platform === "win32" ? "python" : "python3";

/** A file or folder inside the project, or a dotted module name. */
function inside(word: string): boolean {
  return /^(?:\.\/)?[A-Za-z0-9_][\w.-]*(?:\/[\w.-]+)*\/?$/.test(word) && !word.split("/").includes("..");
}

/** `inside`, also with `*` for the files a runner finds itself. */
function insidePattern(word: string): boolean {
  return /^(?:\.\/)?[A-Za-z0-9_*][\w.*-]*(?:\/[\w.*-]+)*\/?$/.test(word) && !word.split("/").includes("..");
}

/** `node --test tests/` runs the folder as if it were a program and fails, so a folder is named by the test files in it (.js, .mjs, .cjs). */
function filesOf(word: string): string {
  return /\*|\.[cm]?[jt]s$/.test(word) ? word : `${word.replace(/\/$/, "")}/**/*.*js`;
}

function unittestArgs(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (/^(?:-v|-q|-f|-b|--verbose|--quiet|--failfast|--buffer)$/.test(a) || (a === "discover" && i === 0) || (i > 0 && args[0] === "discover" && a === ".")) continue;
    if (/^-[stp]$/.test(a) && args[0] === "discover") {
      const value = args[++i];
      if (value === undefined) return false;
      if (a === "-p" ? !/^[\w*?.-]+$/.test(value) : !(value === "." || inside(value))) return false;
      continue;
    }
    if (!inside(a)) return false;
  }
  return true;
}

const pytestArgs = (args: readonly string[]): boolean => args.every((a) => /^(?:-q|-v|-vv|-x)$/.test(a) || inside(a));

export function parseNamedTestCommand(text: string): NamedTestCommand {
  const words = text.trim().replace(/^`+|`+$/g, "").trim().split(/[ \t]+/);
  const [program = "", ...rest] = words;
  if (program === "" || /\n/.test(text.trim())) return { reason: "it is not one command on one line" };
  if (program === "python" || program === "python3") {
    const [flag, module, ...args] = rest;
    if (flag === "-m" && module === "unittest" && unittestArgs(args)) return { argv: [PYTHON, "-m", "unittest", ...args] };
    if (flag === "-m" && module === "pytest" && pytestArgs(args)) return { argv: [PYTHON, "-m", "pytest", ...args] };
  } else if (program === "pytest") {
    if (pytestArgs(rest)) return { argv: [PYTHON, "-m", "pytest", ...rest] };
  } else if (program === "node") {
    if (rest[0] === "--test" && rest.slice(1).every(insidePattern)) return { argv: ["node", "--test", ...rest.slice(1).map(filesOf)] };
  } else if (program === "go") {
    const args = rest.slice(1);
    if (rest[0] === "test" && args.includes("./...") && args.every((a) => a === "./..." || a === "-v")) return { argv: ["go", ...rest] };
  } else if (program === "cargo") {
    if (rest[0] === "test" && rest.slice(1).every((a) => a === "-q" || a === "--quiet")) return { argv: ["cargo", ...rest] };
  }
  return { reason: "KStack only runs python -m unittest, pytest, node --test, go test ./... or cargo test, in a plain form and inside the project" };
}

/** Kept among the spec's files, so the approval is bound to it as to the rest of the spec. */
const fileRel = (runId: string): string => `runs/${runId}/spec/TEST_COMMAND.json`;

export interface RecordedTestCommand {
  readonly argv: string[] | null;
  /** The line for the approval stop when a command was named and is not run. */
  readonly refused: string | null;
}

/** Saves the command the spec named, or that it named one KStack does not run (`argv` null). A file left by an earlier attempt at this spec is removed first. */
export async function recordNamedTestCommand(repoDir: string, runId: string, named: string | undefined): Promise<RecordedTestCommand> {
  await rm(repoRelToAbs(repoDir, fileRel(runId)), { force: true });
  if (named === undefined) return { argv: null, refused: null };
  const parsed = parseNamedTestCommand(named);
  await mkdir(repoRelToAbs(repoDir, `runs/${runId}/spec`), { recursive: true });
  await writeFile(repoRelToAbs(repoDir, fileRel(runId)), `${JSON.stringify({ argv: "argv" in parsed ? parsed.argv : null })}\n`, "utf8");
  if ("reason" in parsed) {
    return { argv: null, refused: `**Test command:** the spec named \`${showHidden(named.replace(/\s+/g, " ").slice(0, 200))}\`, which KStack does not run: ${parsed.reason}. Tests will be reported as unverified.` };
  }
  return { argv: parsed.argv, refused: null };
}

/** Whether the spec of this run named a command. A file that cannot be read counts: something was named, and nobody can say what. */
export async function specNamedTestCommand(repoDir: string, runId: string): Promise<boolean> {
  return readFile(repoRelToAbs(repoDir, fileRel(runId)), "utf8").then(() => true, (err: unknown) => (err as { code?: unknown }).code !== "ENOENT");
}

/** For a saved pin of source `spec`: whether it still is exactly the command among the spec's files, and still one KStack runs. */
export async function isRecordedTestCommand(repoDir: string, runId: string, argv: readonly string[] | null): Promise<boolean> {
  if (argv === null) return false;
  try {
    const saved = JSON.parse(await readFile(repoRelToAbs(repoDir, fileRel(runId)), "utf8")) as { argv?: unknown };
    const again = parseNamedTestCommand(argv.join(" "));
    return "argv" in again && JSON.stringify(again.argv) === JSON.stringify(argv) && JSON.stringify(saved.argv) === JSON.stringify(argv);
  } catch {
    return false;
  }
}
