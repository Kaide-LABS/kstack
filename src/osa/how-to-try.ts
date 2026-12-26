// The command the last message gives a person to try the finished project. It comes from the README, which an AI tool wrote, and the person types it as it is, so
// it is named only when KStack is sure of two things: that it is a command (it starts a file, or a script, that is in the project), and that it is enough
// (nothing has to be installed, set up or run before it). In any doubt the message says that the README tells how. A wrong command is worse than none.

import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

export interface HowToTry {
  /** Null: the README says how. */
  readonly command: string | null;
  /** A file the command names that is not in the project: it stands for one of the person's own. */
  readonly yourFile: string | null;
}

const SEE_README: HowToTry = { command: null, yourFile: null };

const SHELL_LANGUAGES = /^(?:sh|bash|zsh|shell|console|terminal|cmd|bat|powershell|ps1)$/i;
/** Only these can be typed as they stand in any shell. Everything else (a pipe, a placeholder in `<>`, a variable) needs somebody who knows. */
const PLAIN = /^[\w./:=@%+, -]+(?:"[\w./:=@%+,!? -]*"[\w./:=@%+, -]*)*$/;
const PLACEHOLDER = /\b(?:path\/to|your[-_]?\w*|my[-_](?:file|folder|project)|FILE|PATH|NAME|DIR|INPUT|OUTPUT)\b|\.\.\./;
const PROGRAMS = /^(?:python3?|py|node|npm|npx|pnpm|yarn|bun|deno|go|cargo|ruby|bundle|rails|php|composer|java|javac|mvn|gradle|dotnet|make|cmake|docker|docker-compose|podman|flask|uvicorn|gunicorn|streamlit|bash|sh|\.\/[\w./-]+)$/;
/** Words of a step that comes before the first run. */
const STEP = /\b(?:pip3?|pipx|poetry|conda|uv|brew|apt|apt-get|sudo|choco|winget|scoop|venv|virtualenv|chmod|createdb|psql|git clone)\b|\b(?:npm|pnpm|yarn|bun|bundle|composer|go|cargo) (?:i|ci|install|add|get|build|run build|link)\b|\b(?:source|export|set|cp|copy|mv|touch|mkdir|cd|curl|wget) [\w./$"~-]|\bdocker\b|\.env\b|\$env:|\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/;
const NEEDS = /\b(?:install(?:ed|ing|ation)?|set ?up|set|configure|prerequisites?|requires?|requirements?|required|needs?|depend(?:s|ency|encies)|environment variables?|api keys?|tokens?|credentials|database|migrat\w+|activate|compile|build it|first|before)\b/i;
/** A sentence that says there is no such step, or asks for nothing but the language itself, which the project is written in. */
const NEEDS_NOTHING = /\b(?:no|nothing|zero|without(?: any)?)\b[^.]*\b(?:install\w*|dependenc\w+|packages?|libraries|set ?up|requirements?|configur\w+|else|build step)\b|\b(?:requires?|requirements?|required|needs?|prerequisites?)\b\W*(?:is |are |only |just |you |to have |have |a |any |recent |version |of |installed |standard |library )*(?:Python|Node(?:\.js)?|Go|Rust|Cargo|Ruby|PHP)\b[ \d.+x]*(?:or (?:newer|later|higher|above))?[\s.,;:)*]*(?:\(?standard library only\)?|(?:is )?installed)?[\s.,;:)*]*$/i;

const NEEDS_HEADING = /^\s*#+.*\b(?:requirements?|prerequisites?|dependenc\w+|install\w*|set ?up|before)\b/i;
/** A line under such a heading that names only the language: "- Python 3.8 or newer". */
const ONLY_LANGUAGE = /^[\s*+-]*(?:Python|Node(?:\.js)?|Go|Rust|Cargo|Ruby|PHP)\b[ \d.+>=x]*(?:or (?:newer|later|higher|above))?(?: \(standard library only\))?[\s.]*$/i;

/** Whether what is said outside of the code blocks speaks of something to do or to have first. */
function speaksOfSteps(prose: readonly string[]): boolean {
  let underNeeds = false;
  for (const line of prose.map((l) => l.replace(/\*{2,3}/g, ""))) {
    // A heading alone names no step; what stands under it does.
    if (/^\s*#/.test(line)) {
      underNeeds = NEEDS_HEADING.test(line);
      continue;
    }
    if (line.trim() === "" || ONLY_LANGUAGE.test(line)) continue;
    for (const s of line.split(/(?<=[.!?;])\s+/)) if (STEP.test(s) || ((underNeeds || NEEDS.test(s)) && !NEEDS_NOTHING.test(s))) return true;
  }
  return false;
}

interface Block {
  readonly language: string;
  readonly lines: readonly string[];
}

/** The README's code blocks in order, and what is outside of them. Null when a block is not closed: nobody can tell then what is a command. */
function split(readme: string): { readonly blocks: readonly Block[]; readonly prose: readonly string[] } | null {
  const blocks: Block[] = [];
  const prose: string[] = [];
  let open: { fence: string; language: string; lines: string[] } | null = null;
  for (const line of readme.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
    if (open !== null) {
      if (mark !== null && line.trim().startsWith(open.fence) && /^[`~]+$/.test(line.trim())) {
        blocks.push(open);
        open = null;
      } else open.lines.push(line.trim());
    } else if (mark !== null) open = { fence: mark[1] as string, language: mark[2] as string, lines: [] };
    else prose.push(line);
  }
  return open === null ? { blocks, prose } : null;
}

const words = (command: string): string[] => (command.match(/"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^"(.*)"$/, "$1"));
const isTest = (command: string): boolean => /^(?:npm|pnpm|yarn|bun)(?: run)? (?:t|test)\b|\bpytest\b|\bunittest\b|^node (?:.* )?--test\b|^(?:go|cargo|deno|dotnet|make|mvn|gradle) test\b|^(?:python3?|node|bun|ruby|php) (?:\S*\/)?(?:tests?\/\S+|test[_-]\S+|\S+[._-]test\.\w+)/.test(command);

/** The commands of a block: the lines after a `$ ` where there are such, else every line that is not a comment. Null for a block that holds none, as a folder tree. */
function commandsOf(block: Block): readonly string[] | null {
  const lines = block.lines.filter((l) => l !== "" && !l.startsWith("#"));
  const typed = lines.filter((l) => /^[$>] /.test(l)).map((l) => l.slice(2).trim());
  if (typed.length > 0) return typed;
  if (SHELL_LANGUAGES.test(block.language)) return lines;
  if (block.language !== "" && !/^te?xt$/i.test(block.language)) return null;
  return lines.some((l) => PROGRAMS.test(words(l)[0] ?? "") || STEP.test(l)) ? lines : null;
}

/** Which thing in the project a command starts, as `python wordcount.py`; null when KStack does not know its form. */
function starts(command: string): { readonly tool: string; readonly file?: string; readonly script?: string; readonly rest: readonly string[] } | null {
  const [program = "", ...args] = words(command);
  const [first = "", second = ""] = args;
  if (/^(?:python3?|node|ruby|php)$/.test(program)) {
    return /^(?:\.\/)?[\w-][\w./-]*\.\w+$/.test(first) ? { tool: `${program.replace(/3$/, "")} ${first.replace(/^\.\//, "")}`, file: first, rest: args.slice(1) } : null;
  }
  if (program === "npm") {
    const script = first === "start" ? "start" : first === "run" && /^(?:start|dev|serve)$/.test(second) ? second : null;
    return script === null ? null : { tool: `npm ${script}`, script, rest: args.slice(first === "run" ? 2 : 1) };
  }
  if (program === "go" && first === "run" && /^(?:\.|(?:\.\/)?[\w-][\w./-]*\.go)$/.test(second)) return { tool: `go ${second}`, file: second === "." ? "go.mod" : second, rest: args.slice(2) };
  if (program === "cargo" && first === "run") return { tool: "cargo run", file: "Cargo.toml", rest: args.slice(1) };
  return null;
}

const isFile = (path: string): Promise<boolean> => stat(path).then((s) => s.isFile(), () => false);
const read = (path: string): Promise<string> => readFile(path, "utf8").catch(() => "");

/** Whether the project itself says that something must be installed before it can run. */
async function needsInstall(dir: string, program: string): Promise<boolean> {
  if (program === "node" || program === "npm") {
    const text = await read(join(dir, "package.json"));
    if (text === "") return false;
    try {
      const pkg = JSON.parse(text) as { dependencies?: object; devDependencies?: object; optionalDependencies?: object };
      return [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies].some((d) => d !== undefined && Object.keys(d).length > 0);
    } catch {
      return true;
    }
  }
  if (program.startsWith("python")) {
    if (/^\s*[A-Za-z-]/m.test(await read(join(dir, "requirements.txt"))) || (await isFile(join(dir, "Pipfile"))) || (await isFile(join(dir, "setup.py")))) return true;
    const pyproject = await read(join(dir, "pyproject.toml"));
    return /^\s*dependencies\s*=\s*\[\s*[^\]\s]/m.test(pyproject) || /^\[tool\.poetry\.dependencies\]/m.test(pyproject);
  }
  if (program === "ruby") return isFile(join(dir, "Gemfile"));
  if (program === "php") return isFile(join(dir, "composer.json"));
  return false;
}

/** The one command that is sure to work, or that the README says how. Null when the project has no README. */
export async function howToTry(dir: string): Promise<HowToTry | null> {
  const readme = await read(join(dir, "README.md"));
  if (readme.trim() === "") return null;
  const parts = split(readme);
  if (parts === null) return SEE_README;

  if (speaksOfSteps(parts.prose)) return SEE_README;

  let command: string | null = null;
  let tool: string | null = null;
  for (const block of parts.blocks) {
    const commands = commandsOf(block);
    if (commands === null) {
      // Before the command it may be a file to write first; after it, it is what the command prints.
      if (command === null) return SEE_README;
      continue;
    }
    for (const line of commands.filter((c) => !isTest(c))) {
      const it = starts(line);
      if (it === null || (tool !== null && it.tool !== tool)) return SEE_README;
      command ??= line;
      tool ??= it.tool;
    }
  }
  if (command === null) return SEE_README;
  // The same in a sentence or an indented block: a second program may be a step before the first.
  const spans = parts.prose.flatMap((l) => [...[...l.matchAll(/`([^`]+)`/g)].map((m) => m[1] as string), ...(/^(?: {4}|\t)/.test(l) ? [l.trim()] : [])]);
  if (spans.some((s) => PROGRAMS.test(words(s)[0] ?? "") && words(s).length > 1 && !isTest(s) && starts(s)?.tool !== tool)) return SEE_README;

  const it = starts(command);
  if (it === null || command.length > 200 || !PLAIN.test(command) || PLACEHOLDER.test(command) || command.split(/[\s/]/).includes("..")) return SEE_README;
  if (it.file !== undefined && !(await isFile(join(dir, it.file)))) return SEE_README;
  if (it.script !== undefined) {
    try {
      const pkg = JSON.parse(await read(join(dir, "package.json"))) as { scripts?: Record<string, unknown> };
      if (typeof pkg.scripts?.[it.script] !== "string") return SEE_README;
    } catch {
      return SEE_README;
    }
  }
  if (await needsInstall(dir, words(command)[0] as string)) return SEE_README;

  const missing: string[] = [];
  for (const [i, arg] of it.rest.entries()) {
    if (!/^[\w./ -]*\.[A-Za-z]\w{0,4}$/.test(arg) || arg.startsWith("-") || (await isFile(join(dir, arg)))) continue;
    // The value of an option may be a file that is written, not read.
    if (i > 0 && (it.rest[i - 1] as string).startsWith("-")) return SEE_README;
    missing.push(arg);
  }
  return missing.length > 1 ? SEE_README : { command, yourFile: missing[0] ?? null };
}
