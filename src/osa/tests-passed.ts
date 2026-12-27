// When KStack may say that the tests passed: the command the person approved, run by KStack itself, on the final files, with at least one test that really
// ran and none that failed. Anything else is said as it is. `readTestRun` judges one run (every run goes through it, see test-runner.ts); `finalTests` gives the
// answer for the finished project, once, at the end. The report carries that answer, and every message, summary and status reads it from there.

import type { PhaseSuiteGate } from "../dispatch/suite-gate-types.ts";
import { unverifiedSentence } from "../dispatch/run-loop.ts";
import { workingTreeChanges } from "../verify/git.ts";
import type { SuiteRunResult } from "./suite-results.ts";
import { testScriptIsApproved, type TestCommandPin } from "./test-command.ts";

const num = (text: string | undefined, re: RegExp): number => Number(re.exec(text ?? "")?.[1] ?? 0);

type Counts = readonly [ran: number, failed: number, skipped?: number];

/** How the known test runners sum a run up, and what each says about tests that ran, failed and were skipped (a skipped one did not run). Blank lines are taken out before. */
const SUMMARIES: readonly (readonly [RegExp, (m: RegExpMatchArray) => Counts])[] = [
  // unittest. An expected failure is a test that ran and did what its author wrote down; a success nobody expected is a failure to unittest.
  [/^Ran (\d+) tests? in .*\n(?:OK|FAILED|NO TESTS RAN)(.*)$/gm, (m) => {
    const skipped = num(m[2], /skipped=(\d+)/);
    return [Number(m[1]) - skipped, num(m[2], /(?<!expected )failures=(\d+)/) + num(m[2], /errors=(\d+)/) + num(m[2], /unexpected successes=(\d+)/), skipped];
  }],
  // pytest, jest, vitest: "1 failed, 2 passed", in the runner's own summary line
  [/^(?:(?:=+ )?(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d.*|[ \t]*Tests:?[ \t]+(\d+ (?:passed|failed|skipped|todo)\b.*))$/gm, (m) => {
    const line = m[1] ?? m[2];
    const failed = num(line, /(\d+) failed/) + num(line, /(\d+) errors?/);
    return [num(line, /(\d+) passed/) + num(line, /(\d+) xfailed/) + num(line, /(\d+) xpassed/) + failed, failed, num(line, /(\d+) skipped/) + num(line, /(\d+) todo/)];
  }],
  // node --test and TAP; mocha; bun
  [/^[ \t]*(?:# |ℹ )?(?:pass +(\d+)|(\d+) pass(?:ing)?(?: \(.*\))?)$/gm, (m) => [Number(m[1] ?? m[2]), 0]],
  [/^[ \t]*(?:# |ℹ )?(?:fail +(\d+)|(\d+) fail(?:ing)?)$/gm, (m) => [Number(m[1] ?? m[2]), Number(m[1] ?? m[2])]],
  [/^[ \t]*(?:(?:# |ℹ )(?:skipped|todo) +(\d+)|(\d+) (?:pending|skip))$/gm, (m) => [0, 0, Number(m[1] ?? m[2])]],
  // node --test counts a file that holds no test as one test, named after the file
  [/^(?:ok \d+ - |✔ ).+\.[cm]?[jt]sx?(?: \([\d.]+ms\))?$/gm, () => [-1, 0]],
  // Node 22 ends well, and counts no failure, when the after() of a group fails; Node 24 does not
  [/^[ \t]*not ok \d+ - (?!.* # TODO\b).*\n[ \t]*---\n(?:(?![ \t]*\.\.\.$).*\n){0,6}?[ \t]*failureType: 'hookFailed'$/gm, () => [0, 1]],
  // go (with -v, see test-runner.ts: its "ok" line for a package does not tell that every test was skipped), cargo
  [/^--- PASS: /gm, () => [1, 0]],
  [/^--- SKIP: /gm, () => [0, 0, 1]],
  [/^(?:--- FAIL: |FAIL[ \t]+\S+[ \t](?!\[setup failed\]))/gm, () => [1, 1]],
  [/^test result: \w+\. (\d+) passed; (\d+) failed(?:; (\d+) ignored)?/gm, (m) => [Number(m[1]) + Number(m[2]), Number(m[2]), Number(m[3] ?? 0)]],
  // maven and gradle, dotnet, rspec, phpunit, minitest, deno
  [/Tests run: (\d+), Failures: (\d+), Errors: (\d+)(?:, Skipped: (\d+))?/g, (m) => [Number(m[1]) - Number(m[4] ?? 0), Number(m[2]) + Number(m[3]), Number(m[4] ?? 0)]],
  [/Failed:\s+(\d+), Passed:\s+(\d+), Skipped:(?:\s+(\d+))?/g, (m) => [Number(m[1]) + Number(m[2]), Number(m[1]), Number(m[3] ?? 0)]],
  [/^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/gm, (m) => [Number(m[1]) - Number(m[3] ?? 0), Number(m[2]), Number(m[3] ?? 0)]],
  [/^OK \((\d+) tests?, /gm, (m) => [Number(m[1]), 0]],
  [/^(\d+) (?:runs|tests), \d+ assertions, (\d+) failures, (\d+) errors, (\d+) skips/gm, (m) => [Number(m[1]) - Number(m[4]), Number(m[2]) + Number(m[3]), Number(m[4])]],
  [/^(?:ok|FAILED) \| (\d+) passed.*? \| (\d+) failed(?: \| (\d+) ignored)?/gm, (m) => [Number(m[1]) + Number(m[2]), Number(m[2]), Number(m[3] ?? 0)]],
];

/** What the runners say when they end with an error only because there is nothing to test yet, as in a new project. */
const NOTHING_TO_TEST = /^NO TESTS RAN$|^(?:=+ )?no tests ran in |Start directory is not importable|^Could not find '|does not contain main module|go\.mod file not found|could not find `Cargo\.toml`/m;

/**
 * What Python and the system's shells say when the test program itself is not there: `python -m pytest`, or a program named in a script. Python's words for a
 * module that the project's own code asks for are others ("ModuleNotFoundError: No module named 'x'").
 */
const PROGRAM_MISSING: readonly RegExp[] = [
  /^.*python[\w.]*(?:\.exe)?: No module named ([\w.-]+)$/im,
  /^(?:\S*sh: )(?:line )?(?:\d+: )?([\w./@-]+): (?:command )?not found$/m,
  /^'([^'\n]+)' is not recognized as an internal or external command/m,
];

export interface TestOutput {
  readonly result: Extract<SuiteRunResult, "passed" | "failed" | "no_tests" | "could_not_start">;
  readonly skipped: number;
  /** The program or library that is not installed, for `could_not_start`. */
  readonly missing: string | null;
  /** Set when `missing` is a library the project lists. */
  readonly library?: true;
}

/** Whether a module that was not found is a library the project lists, and not one of its own (see listed-libraries.ts). */
export type MissingLibrary = (module: string, language: "python" | "node") => boolean;

const PYTHON_NOT_FOUND = /^(?:E[ \t]+)?ModuleNotFoundError: No module named '([^'.\n]+)'/;
const NODE_NOT_FOUND = /(?:Cannot find (?:module|package)|Failed to (?:resolve import|load url)) ['"]?([^'"\s]+)/;
/** The last line of a report that names an error decides what that report is about. */
const ERROR_LINE = /^(?:E[ \t]+|[ \t]+error: ['"]|#?[ \t]*)(?:[\w.]*(?:Error|Exception)\b|Failed: |assert\b|Cannot find |Failed to (?:resolve|load))/;
/** Where one failure's report begins: unittest, pytest, jest, TAP, node's and mocha's lists. */
const REPORT_START = /^(?:={30,}|_{2,} .+ _{2,}|={3,} .+ ={3,}|[ \t]*● .*|[ \t]*(?:not )?ok \d+.*|[ \t]*[✖✔] .*|[ \t]*\d+\) .*)$/m;

/** The listed library a line says is not there, or null. */
function libraryOf(line: string, isListed: MissingLibrary): string | null {
  const python = PYTHON_NOT_FOUND.exec(line)?.[1];
  if (python !== undefined) return isListed(python, "python") ? python : null;
  const name = NODE_NOT_FOUND.exec(line)?.[1];
  return name !== undefined && !/^[./]|^[A-Za-z]:|^node:/.test(name) && isListed(name, "node") ? name : null;
}

/** The reports that are about nothing but a listed library that is not installed. */
function librariesMissing(text: string, isListed: MissingLibrary): { readonly name: string | null; readonly reports: number } {
  let name: string | null = null;
  let reports = 0;
  for (const report of text.split(REPORT_START)) {
    const last = report.split("\n").findLast((l) => ERROR_LINE.test(l) || PYTHON_NOT_FOUND.test(l));
    const found = last === undefined ? null : libraryOf(last, isListed);
    if (found === null) continue;
    name ??= found;
    reports++;
  }
  return { name, reports };
}

/**
 * What a run that ended by itself shows. Only `passed` is a pass, and it needs a test that ran: an exit code alone says nothing about tests. A test program
 * that is not there says nothing about them either, so it is never a failure.
 */
export function readTestRun(output: string, exitCode: number, isListed: MissingLibrary = () => false): TestOutput {
  // Blank lines say nothing, and hundreds of thousands of them would keep the patterns below busy for minutes.
  // eslint-disable-next-line no-control-regex
  const text = output.replace(/\u001b\[[\d;]*m/g, "").replaceAll("\r", "").split("\n").filter((l) => l.trim() !== "").join("\n");
  let ran = 0;
  let failed = 0;
  let skipped = 0;
  for (const [line, read] of SUMMARIES) for (const m of text.matchAll(line)) {
    const [r, f, s = 0] = read(m);
    ran += r;
    failed += f;
    skipped += s;
  }
  const is = (result: TestOutput["result"], missing: string | null = null, library?: true): TestOutput => ({ result, skipped, missing, ...(library === true ? { library } : {}) });
  // A library that is nowhere says nothing about the tests. One failure that is about something else, and they have failed.
  if (exitCode !== 0) {
    const absent = librariesMissing(text, isListed);
    if (absent.name !== null && absent.reports >= failed) return is("could_not_start", absent.name, true);
  }
  if (failed > 0) return is("failed");
  if (exitCode === 0) return is(ran > 0 ? "passed" : "no_tests");
  if (ran > 0) return is("failed");
  const missing = PROGRAM_MISSING.map((re) => re.exec(text)?.[1]).find((name) => name !== undefined);
  if (missing !== undefined) return is("could_not_start", missing);
  return is(NOTHING_TO_TEST.test(text) ? "no_tests" : "failed");
}

export function readTestOutput(output: string, exitCode: number): TestOutput["result"] {
  return readTestRun(output, exitCode).result;
}

export type TestsState = "passed" | "failed" | "flaky" | "unverified" | "not recorded";

/** The answer for the finished project. `reason`: why it is not a pass, in words for a person; null when there is nothing to add. */
export interface FinalTests {
  readonly state: TestsState;
  readonly reason: string | null;
  /** Tests that the runner skipped in the run that passed. Absent when there were none. */
  readonly skipped?: number;
}

export interface FinalTestsInput {
  readonly repoDir: string;
  readonly pin: TestCommandPin;
  readonly gate: PhaseSuiteGate;
  /** False when another place (GitHub Actions) ran the tests. */
  readonly ownRunner: boolean;
  readonly phase: number;
  readonly phaseRunId: string;
}

export async function finalTests(i: FinalTestsInput): Promise<FinalTests> {
  // The gate runs the command again unless it ran it itself, in this session, on the same code.
  const verdict = await i.gate.verify({ phase: i.phase, phaseRunId: i.phaseRunId, point: "acceptance", ownRunOnly: true });
  const unverified = (reason: string): FinalTests => ({ state: "unverified", reason });
  if (verdict.kind === "unverified") return unverified(unverifiedSentence(verdict));
  if (verdict.kind === "flaky") return { state: "flaky", reason: "some tests failed once and passed when run again" };
  if (verdict.kind === "not_passed") {
    if (verdict.result === "failed") return { state: "failed", reason: null };
    if (verdict.result === "timed_out") return { state: "failed", reason: "they did not finish in the time allowed" };
    return unverified(verdict.note ?? "the test run was stopped");
  }
  if (!i.ownRunner) return unverified("GitHub Actions reported success for the finished files, but KStack did not run the tests itself");
  if (!(await testScriptIsApproved(i.repoDir, i.pin))) return unverified("the build changed the project's test script, so what ran is not the command you approved");
  const loose = await workingTreeChanges(i.repoDir, [".osa", "runs"]);
  if (loose.trackedModified || loose.staged) return unverified("some files were changed without being saved in git, so they may not be the ones that were tested");
  return { state: "passed", reason: null, ...(verdict.skipped !== undefined ? { skipped: verdict.skipped } : {}) };
}
