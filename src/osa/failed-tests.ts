// Reading which tests failed from a test run's output, and building the command that runs only those tests again (SS2, SS3). Only the repository's own
// `node --test` (directly, or through an `npm test` script that is `node --test ...`) can be narrowed to named tests; every other command reports
// "cannot select" and the caller records that instead of guessing. Pure: no I/O except the optional package.json read in {@link readTestScript}.

import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** What could be read from a failed run: the failing test names, or null when the output has none that can be told apart; and the count the runner printed. */
export interface FailedTests {
  readonly names: readonly string[] | null;
  readonly count: number | null;
}

/** More failed tests than this are never run again: that is no shaky test. */
export const MAX_NAMES = 200;
const MAX_NAME_LENGTH = 200;
const FILE_LIKE = /\.(?:[cm]?[jt]sx?|py|go|rs)$/i;

function clean(name: string): string {
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
}

/** One failed test as the output shows it. A suite or test that failed only because of a test in it is not one of these (that test is). */
export interface FailedTest {
  /** For the record: one line, bounded. */
  readonly name: string;
  /** Exactly as the runner printed it, for the pattern that selects it. */
  readonly title: string;
  /** Where the runner says the test stands (absolute, or relative to where the tests ran); null when it does not say. */
  readonly file: string | null;
  /** The outermost test (or, where the output does not tell the two apart, suite) it is nested in. Node reaches a test inside a test only when that one is selected too. */
  readonly above: string | null;
}

const COLOURS = /\u001b\[[\d;]*m/g;
const DURATION = /\s+\(\d+(?:\.\d+)?ms\)\s*$/;
const TAP_RESULT = /^(\s*)(not )?ok \d+ - (.+?)(\s+# (?:SKIP|TODO).*)?$/;
const linesOf = (output: string): string[] => output.replace(COLOURS, "").split(/\r?\n/);
const tapTitle = (text: string): string => text.replace(/\\([\\#])/g, "$1");

/** `/a/b.test.js:3:61` without its line and column. */
const withoutPosition = (location: string): string => location.replace(/:\d+:\d+$/, "");

/** The `location` and the kind of the TAP result at `at`, read from the block below it. */
function tapBlock(lines: readonly string[], at: number): { readonly file: string | null; readonly parentOnly: boolean; readonly suite: boolean } {
  let file: string | null = null;
  let parentOnly = false;
  let suite = false;
  for (let j = at + 1; j < lines.length && j < at + 40; j++) {
    const next = lines[j] as string;
    if (/^\s*\.\.\.\s*$/.test(next) || TAP_RESULT.test(next)) break;
    if (/failureType:\s*'subtestsFailed'/.test(next)) parentOnly = true;
    if (/^\s*type:\s*'suite'/.test(next)) suite = true;
    const location = /^\s*location:\s*(['"`])(.+)\1\s*$/.exec(next)?.[2];
    if (location !== undefined) file ??= withoutPosition(location.replace(/\\(.)/g, "$1"));
  }
  return { file, parentOnly, suite };
}

function tapFailures(lines: readonly string[]): FailedTest[] {
  const out: FailedTest[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = TAP_RESULT.exec(lines[i] as string);
    // A failing test that is marked "to do" does not fail the run.
    if (m === null || m[2] === undefined || m[4] !== undefined) continue;
    const block = tapBlock(lines, i);
    if (block.parentOnly) continue;
    let above: string | null = null;
    // What a test is nested in is printed after it, one step less indented each time.
    for (let j = i + 1, indent = (m[1] as string).length; indent > 0 && j < lines.length; j++) {
      const outer = TAP_RESULT.exec(lines[j] as string);
      if (outer === null || (outer[1] as string).length >= indent) continue;
      indent = (outer[1] as string).length;
      if (!tapBlock(lines, j).suite) above = tapTitle(outer[3] as string);
    }
    const title = tapTitle(m[3] as string);
    out.push({ name: clean(title), title, file: block.file, above });
  }
  return out;
}

/** The spec reporter: every result where it ran, and at the end, under "failing tests:", each failed test once more with its place. */
function specFailures(lines: readonly string[]): FailedTest[] {
  interface Seen {
    readonly title: string;
    readonly above: string | null;
    readonly parent: boolean;
  }
  const seen: Seen[] = [];
  const placed: { readonly title: string; readonly file: string }[] = [];
  const open: { readonly indent: number; readonly title: string }[] = [];
  let listing = false;
  let place: string | null = null;
  for (const line of lines) {
    if (/^\s*[✖✗×] failing tests:?\s*$/i.test(line)) {
      listing = true;
      place = null;
      continue;
    }
    const at = listing ? /^test at (.+:\d+:\d+)$/.exec(line)?.[1] : undefined;
    if (at !== undefined) {
      place = withoutPosition(at);
      continue;
    }
    const m = /^(\s*)([▶✔✖✗×]) (.+?)\s*$/.exec(line);
    if (m === null) {
      if (line.trim() !== "") place = null;
      continue;
    }
    const indent = (m[1] as string).length;
    const title = (m[3] as string).replace(DURATION, "");
    if (listing) {
      // Indented lines here are the text of an error.
      if (indent > 0 || m[2] === "▶" || m[2] === "✔") continue;
      if (place !== null) placed.push({ title, file: place });
      else seen.push({ title, above: null, parent: false });
      place = null;
      continue;
    }
    while (open.length > 0 && (open.at(-1) as { indent: number }).indent > indent) open.pop();
    const same = open.at(-1)?.indent === indent ? open.pop() : undefined;
    if (m[2] === "▶") {
      // Node 20 also ends a group with this mark, then with its duration.
      if (same?.title !== title || !DURATION.test(m[3] as string)) open.push({ indent, title: m[3] as string });
    } else if (m[2] !== "✔") seen.push({ title, above: open[0]?.title ?? null, parent: same?.title === title });
  }
  const aboveOf = (title: string): string | null => seen.find((s) => s.title === title && s.above !== null)?.above ?? null;
  const out: FailedTest[] = placed.map((p) => ({ name: clean(p.title), title: p.title, file: p.file, above: aboveOf(p.title) }));
  // A group that is not in the list at the end failed only because of a test in it. Without such a list nobody can tell, and it is kept.
  for (const s of seen) {
    if (placed.some((p) => p.title === s.title) || (placed.length > 0 && s.parent)) continue;
    out.push({ name: clean(s.title), title: s.title, file: null, above: s.above });
  }
  return out;
}

const slashed = (path: string): string => path.replace(/\\/g, "/");

/** A failure named after its file: the file itself did not load or did not end well. Where the test stands tells such a name from one that only looks like a path. */
function isFileFailure(test: FailedTest): boolean {
  const title = slashed(test.title);
  if (test.file === null) return FILE_LIKE.test(test.name) || title.includes("/");
  return `/${slashed(test.file)}`.endsWith(`/${title.replace(/^(?:\.?\/)+/, "")}`);
}

/** Every failed test the output of `node --test` shows (TAP or spec reporter), each test of each file once. Files that failed as a whole are left out. */
export function failedTestsIn(output: string): { readonly tests: readonly FailedTest[]; readonly files: boolean } {
  const lines = linesOf(output);
  const all = [...tapFailures(lines), ...specFailures(lines)].filter((t) => t.name !== "");
  const tests = all.filter((t) => !isFileFailure(t));
  const once = new Map(tests.map((t) => [JSON.stringify([t.title, t.file, t.above]), t]));
  return { tests: [...once.values()], files: tests.length < all.length };
}

/** How often each test title is reported as failed: tests in different parents, or made by a loop, may share one. */
export function failedTitlesIn(output: string): ReadonlyMap<string, number> {
  const lines = linesOf(output);
  const out = new Map<string, number>();
  for (const { title } of [...tapFailures(lines), ...specFailures(lines)]) out.set(title, (out.get(title) ?? 0) + 1);
  return out;
}

/** How often each test title is reported as passed. A skipped test did not pass. */
export function passedTestsIn(output: string): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const line of linesOf(output)) {
    const tap = TAP_RESULT.exec(line);
    const title = tap !== null ? (tap[2] === undefined && tap[4] === undefined ? tapTitle(tap[3] as string) : undefined) : /^\s*✔ (.+?)\s*$/.exec(line)?.[1]?.replace(DURATION, "");
    if (title !== undefined) out.set(title, (out.get(title) ?? 0) + 1);
  }
  return out;
}

/**
 * Failing test names from `node --test` output, TAP or spec reporter. A suite that failed only because a subtest in it failed is not listed (the subtest is).
 * A failure whose name is a file path (the file did not load) is not a test name: when any are present the names are `null`, because the failed set is not
 * known. Output with no failure lines gives `names: null` too.
 */
export function parseFailedTests(output: string): FailedTests {
  const { tests, files } = failedTestsIn(output);
  const names = [...new Set(tests.map((t) => t.name))];
  const countMatch = /^(?:#|ℹ)\s+fail\s+(\d+)\s*$/m.exec(output.replace(COLOURS, ""));
  const count = countMatch?.[1] === undefined ? null : Number(countMatch[1]);
  if (files || names.length === 0) return { names: null, count };
  return { names: names.slice(0, MAX_NAMES), count };
}

/** True when `name` is a program that runs Node (`node`, `node.exe`, `nodejs`). */
function isNodeProgram(program: string): boolean {
  return /^(?:node|nodejs)(?:\.exe)?$/i.test(basename(program.replace(/\\/g, "/")));
}

/** The `scripts.test` text of the repository's package.json, or null; `around`: npm runs a `pretest` or `posttest` script with it. */
export async function readTestScript(repoDir: string): Promise<{ readonly text: string | null; readonly around: boolean }> {
  try {
    const { scripts } = JSON.parse(await readFile(join(repoDir, "package.json"), "utf8")) as { scripts?: Readonly<Record<string, unknown>> };
    return { text: typeof scripts?.["test"] === "string" ? scripts["test"] : null, around: scripts?.["pretest"] !== undefined || scripts?.["posttest"] !== undefined };
  } catch {
    return { text: null, around: false };
  }
}

function patternFlag(name: string): string {
  return `--test-name-pattern=^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
}

export type RerunPlan =
  | { readonly argv: readonly string[]; readonly note: null; /** Set when the script's own `node --test` is started without npm: what npm would have set for it. */ readonly script?: ScriptLaunch }
  | { readonly argv: null; readonly note: string; /** The tests can only be judged by running everything once more. */ readonly whole?: true };

export interface ScriptLaunch {
  readonly text: string;
  readonly env: Readonly<Record<string, string>>;
  /** The script's earlier commands (which may prepare something) are not run again. */
  readonly partly?: true;
}

/** The `node --test` a test command comes down to, as far as it can be read for certain. */
export interface NodeTestCall {
  readonly program: string;
  /** Node's own options, `--test` among them. */
  readonly options: readonly string[];
  /** The files or globs it is given; empty: Node looks for test files itself. */
  readonly patterns: readonly string[];
  /** Set when an npm script starts it. */
  readonly script: ScriptLaunch | null;
}

const OPTIONS_ALONE = new Set(
  ("--test --test-only --test-force-exit --test-update-snapshots --experimental-test-coverage --experimental-test-module-mocks --experimental-test-snapshots --experimental-strip-types " +
    "--no-experimental-strip-types --experimental-transform-types --experimental-vm-modules --experimental-sqlite --enable-source-maps --expose-gc --no-warnings --trace-warnings " +
    "--no-deprecation --trace-deprecation --throw-deprecation --trace-uncaught --preserve-symlinks").split(" "),
);
const OPTIONS_WITH_VALUE = new Set(
  ("-r --require --import --loader --experimental-loader -C --conditions --env-file --env-file-if-exists --disable-warning --unhandled-rejections --test-reporter --test-reporter-destination " +
    "--test-concurrency --test-timeout --test-name-pattern --test-skip-pattern --test-isolation --test-global-setup --test-coverage-include --test-coverage-exclude --test-coverage-lines " +
    "--test-coverage-branches --test-coverage-functions").split(" "),
);

/** Splits what follows `node` into options and files. Null when that cannot be told, or when an option chooses among the files itself. */
function nodeTestArgs(args: readonly string[]): Pick<NodeTestCall, "options" | "patterns"> | null {
  let i = 0;
  while (i < args.length && (args[i] as string).startsWith("-") && args[i] !== "--") {
    const option = args[i] as string;
    if (/^--test-(?:shard|rerun-failures)(?:=|$)/.test(option)) return null;
    if (OPTIONS_WITH_VALUE.has(option)) i += 2;
    else {
      // An option this list does not know: is the next word its value, or a file?
      if (!option.includes("=") && !OPTIONS_ALONE.has(option) && args[i + 1]?.startsWith("-") === false) return null;
      i += 1;
    }
  }
  const options = args.slice(0, i);
  // Node takes every word after the first file for a file, also one that looks like an option.
  return options.includes("--test") ? { options, patterns: args.slice(args[i] === "--" ? i + 1 : i) } : null;
}

/** The commands of an npm script, in words. Null when a shell would do more with it than split it. */
function scriptParts(script: string, windows: boolean): string[][] | null {
  const parts: string[][] = [[]];
  let word: string | null = null;
  const end = (): void => {
    if (word !== null) (parts.at(-1) as string[]).push(word);
    word = null;
  };
  for (let i = 0; i < script.length; i++) {
    const c = script[i] as string;
    if (c === '"' || (c === "'" && !windows)) {
      const close = script.indexOf(c, i + 1);
      const inside = script.slice(i + 1, close);
      if (close === -1 || (windows ? /%/ : c === '"' ? /[$`\\]/ : /(?!)/).test(inside)) return null;
      word = (word ?? "") + inside;
      i = close;
    } else if (c === "&" && script[i + 1] === "&") {
      end();
      parts.push([]);
      i += 1;
    } else if (/\s/.test(c) && c !== "\n") end();
    else if (/[|&;<>()\n]/.test(c) || (windows ? /[%^]/ : /[$`\\]/).test(c) || (c === "#" && word === null)) return null;
    else word = (word ?? "") + c;
  }
  end();
  return parts;
}

/** `NAME=value` words before the program, also behind `cross-env`. */
function withoutAssignments(words: readonly string[]): { readonly env: Record<string, string>; readonly rest: readonly string[] } {
  const env: Record<string, string> = {};
  let i = words[0] === "cross-env" ? 1 : 0;
  for (let m; (m = /^([A-Za-z_]\w*)=(.*)$/s.exec(words[i] ?? "")) !== null; i++) env[m[1] as string] = m[2] as string;
  return { env, rest: words.slice(i) };
}

const isTestPart = (words: readonly string[]): boolean => {
  const { rest } = withoutAssignments(words);
  return isNodeProgram(rest[0] ?? "") && rest.includes("--test");
};

const isNpmTest = (argv: readonly string[]): boolean => {
  const [program = "", ...rest] = argv;
  return /^npm(?:\.cmd)?$/i.test(program) && ((rest.length === 1 && rest[0] === "test") || (rest.length === 2 && rest[0] === "run" && rest[1] === "test"));
};

/** Commands that change the shell for the ones after them. */
const CHANGES_SHELL = /^(?:cd|chdir|pushd|popd|export|set|unset|source|\.|call|umask|ulimit)$/i;

/** The `node --test` behind `argv`, or null when it cannot be read for certain; then only names can select, not files. */
export function nodeTestCall(argv: readonly string[], testScript: string | null, windows = process.platform === "win32"): NodeTestCall | null {
  const [program = "", ...rest] = argv;
  if (isNodeProgram(program)) {
    const read = nodeTestArgs(rest);
    return read === null ? null : { program, ...read, script: null };
  }
  const parts = isNpmTest(argv) && testScript !== null ? scriptParts(testScript, windows) : null;
  const last = parts?.at(-1);
  if (parts === null || last === undefined || parts.filter(isTestPart).length !== 1 || !isTestPart(last) || parts.some((p) => CHANGES_SHELL.test(p[0] ?? ""))) return null;
  const { env, rest: words } = withoutAssignments(last);
  const read = nodeTestArgs(words.slice(1));
  return read === null ? null : { program: words[0] as string, ...read, script: { text: testScript as string, env, ...(parts.length > 1 ? { partly: true } : {}) } };
}

/**
 * The command that runs only the named tests again, or the reason it cannot be built. Supported: `node --test ...` and `npm test` / `npm run test` when
 * package.json's test script ends with `node ... --test ...`. With `files` (and the call they were matched against) only these test files are loaded; without,
 * Node loads every file and runs the named tests in them. The pinned argv itself is never changed; this builds a separate one.
 */
export function rerunCommand(argv: readonly string[], names: readonly string[], testScript: string | null, only: { readonly call: NodeTestCall; readonly files: readonly string[] } | null = null): RerunPlan {
  if (names.length === 0) return { argv: null, note: "the failed tests could not be told apart in the output, so only the whole suite can be run again" };
  const flags = names.map(patternFlag);
  const [program, ...rest] = argv;
  if (program === undefined) return { argv: null, note: "there is no command to run again" };
  if (only !== null) {
    const { call, files } = only;
    // Behind npm, words can only be added at the end. That is enough unless the script names files itself.
    if (call.script !== null && call.patterns.length === 0) return { argv: [...argv, "--", ...flags, ...files], note: null };
    const at = call.options.indexOf("--test") + 1;
    return { argv: [call.program, ...call.options.slice(0, at), ...flags, ...call.options.slice(at), ...files], note: null, ...(call.script !== null ? { script: call.script } : {}) };
  }
  if (isNodeProgram(program)) {
    const at = rest.indexOf("--test");
    if (at === -1) return { argv: null, note: "this command is not `node --test`, so its failed tests cannot be selected" };
    return { argv: [program, ...rest.slice(0, at + 1), ...flags, ...rest.slice(at + 1)], note: null };
  }
  if (isNpmTest(argv)) {
    const windows = process.platform === "win32";
    const parts = testScript === null ? null : scriptParts(testScript, windows);
    const isNode = parts === null ? testScript !== null && /^\s*node\s/.test(testScript) && /(?:^|\s)--test(?:\s|$)/.test(testScript) : parts.some(isTestPart);
    if (!isNode) return { argv: null, note: "the npm test script is not `node --test`, so its failed tests cannot be selected" };
    // What npm adds goes to the last command only, and what stands after the one that failed has not run at all yet.
    const lastOnly = parts === null ? !/[|&;\n]/.test(testScript as string) : parts.filter(isTestPart).length === 1 && isTestPart(parts.at(-1) as string[]);
    if (!lastOnly) return { argv: null, note: "the npm test script does more than run these tests", whole: true };
    // What npm adds stands after the files the script names, and Node takes it for more files: everything would run, under a limit meant for a few tests.
    const { rest: words } = withoutAssignments(parts?.at(-1) ?? []);
    if ((nodeTestArgs(words.slice(1))?.patterns.length ?? 0) > 0) return { argv: null, note: "the npm test script names its files itself", whole: true };
    return { argv: [program, ...rest, "--", ...flags], note: null };
  }
  return { argv: null, note: "this test command cannot select individual tests, so the failed ones were not run again" };
}

/** Failing names present in `current` and absent from `baseline`. Pure. */
export function newFailures(current: readonly string[], baseline: readonly string[]): string[] {
  const known = new Set(baseline);
  return current.filter((name) => !known.has(name));
}
