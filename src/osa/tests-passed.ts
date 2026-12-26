// When KStack may say that the tests passed: the command the person approved, run by KStack itself, on the final files, with at least one test that really
// ran and none that failed. Anything else is said as it is. `readTestOutput` judges one run (every run goes through it, see test-runner.ts); `finalTests` gives the
// answer for the finished project, once, at the end. The report carries that answer, and every message, summary and status reads it from there.

import type { PhaseSuiteGate } from "../dispatch/suite-gate-types.ts";
import { UNVERIFIED_SENTENCES } from "../dispatch/run-loop.ts";
import { workingTreeChanges } from "../verify/git.ts";
import type { SuiteRunResult } from "./suite-results.ts";
import { testScriptIsApproved, type TestCommandPin } from "./test-command.ts";

const num = (text: string | undefined, re: RegExp): number => Number(re.exec(text ?? "")?.[1] ?? 0);

/** How the known test runners sum a run up, and what each says about tests that ran (a skipped one did not) and failed. */
const SUMMARIES: readonly (readonly [RegExp, (m: RegExpMatchArray) => readonly [ran: number, failed: number]])[] = [
  // unittest
  [/^Ran (\d+) tests? in .*\n+(?:OK|FAILED|NO TESTS RAN)(.*)$/gm, (m) => [Number(m[1]) - num(m[2], /skipped=(\d+)/), num(m[2], /failures=(\d+)/) + num(m[2], /errors=(\d+)/)]],
  // pytest, jest, vitest: "1 failed, 2 passed", in the runner's own summary line
  [/^(?:(?:=+ )?(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d.*|\s*Tests:?\s+(\d+ (?:passed|failed|skipped|todo)\b.*))$/gm, (m) => {
    const line = m[1] ?? m[2];
    const failed = num(line, /(\d+) failed/) + num(line, /(\d+) errors?/);
    return [num(line, /(\d+) passed/) + num(line, /(\d+) xfailed/) + failed, failed];
  }],
  // node --test and TAP; mocha; bun
  [/^\s*(?:# |ℹ )?(?:pass +(\d+)|(\d+) pass(?:ing)?(?: \(.*\))?)$/gm, (m) => [Number(m[1] ?? m[2]), 0]],
  [/^\s*(?:# |ℹ )?(?:fail +(\d+)|(\d+) fail(?:ing)?)$/gm, (m) => [Number(m[1] ?? m[2]), Number(m[1] ?? m[2])]],
  // node --test counts a file that holds no test as one test, named after the file
  [/^(?:ok \d+ - |✔ )\S+\.[cm]?[jt]sx?(?: \([\d.]+ms\))?$/gm, () => [-1, 0]],
  // go (with -v, see test-runner.ts: its "ok" line for a package does not tell that every test was skipped), cargo
  [/^--- PASS: /gm, () => [1, 0]],
  [/^(?:--- FAIL: |FAIL[ \t]+\S+[ \t](?!\[setup failed\]))/gm, () => [1, 1]],
  [/^test result: \w+\. (\d+) passed; (\d+) failed/gm, (m) => [Number(m[1]) + Number(m[2]), Number(m[2])]],
  // maven and gradle, dotnet, rspec, phpunit, minitest, deno
  [/Tests run: (\d+), Failures: (\d+), Errors: (\d+)(?:, Skipped: (\d+))?/g, (m) => [Number(m[1]) - Number(m[4] ?? 0), Number(m[2]) + Number(m[3])]],
  [/Failed:\s+(\d+), Passed:\s+(\d+), Skipped:/g, (m) => [Number(m[1]) + Number(m[2]), Number(m[1])]],
  [/^(\d+) examples?, (\d+) failures?(?:, (\d+) pending)?/gm, (m) => [Number(m[1]) - Number(m[3] ?? 0), Number(m[2])]],
  [/^OK \((\d+) tests?, /gm, (m) => [Number(m[1]), 0]],
  [/^(\d+) (?:runs|tests), \d+ assertions, (\d+) failures, (\d+) errors, (\d+) skips/gm, (m) => [Number(m[1]) - Number(m[4]), Number(m[2]) + Number(m[3])]],
  [/^(?:ok|FAILED) \| (\d+) passed.*? \| (\d+) failed/gm, (m) => [Number(m[1]) + Number(m[2]), Number(m[2])]],
];

/** What the runners say when they end with an error only because there is nothing to test yet, as in a new project. */
const NOTHING_TO_TEST = /^NO TESTS RAN$|^(?:=+ )?no tests ran in |Start directory is not importable|^Could not find '|does not contain main module|go\.mod file not found|could not find `Cargo\.toml`/m;

/** What a run that ended by itself shows. Only `passed` is a pass, and it needs a test that ran: an exit code alone says nothing about tests. */
export function readTestOutput(output: string, exitCode: number): Extract<SuiteRunResult, "passed" | "failed" | "no_tests"> {
  // eslint-disable-next-line no-control-regex
  const text = output.replace(/\u001b\[[\d;]*m/g, "").replaceAll("\r", "");
  let ran = 0;
  let failed = 0;
  for (const [line, read] of SUMMARIES) for (const m of text.matchAll(line)) {
    const [r, f] = read(m);
    ran += r;
    failed += f;
  }
  if (failed > 0) return "failed";
  if (exitCode !== 0) return ran <= 0 && NOTHING_TO_TEST.test(text) ? "no_tests" : "failed";
  return ran > 0 ? "passed" : "no_tests";
}

export type TestsState = "passed" | "failed" | "flaky" | "unverified" | "not recorded";

/** The answer for the finished project. `reason`: why it is not a pass, in words for a person; null when there is nothing to add. */
export interface FinalTests {
  readonly state: TestsState;
  readonly reason: string | null;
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
  if (verdict.kind === "unverified") return unverified(UNVERIFIED_SENTENCES[verdict.reason]);
  if (verdict.kind === "flaky") return { state: "flaky", reason: "some tests failed once and passed when run again" };
  if (verdict.kind === "not_passed") {
    if (verdict.result === "failed") return { state: "failed", reason: null };
    if (verdict.result === "timed_out") return { state: "failed", reason: "they did not finish in the time allowed" };
    return unverified(verdict.note ?? (verdict.result === "cancelled" ? "the test run was stopped" : "the test command could not be started on this computer"));
  }
  if (!i.ownRunner) return unverified("GitHub Actions reported success for the finished files, but KStack did not run the tests itself");
  if (!(await testScriptIsApproved(i.repoDir, i.pin))) return unverified("the build changed the project's test script, so what ran is not the command you approved");
  const loose = await workingTreeChanges(i.repoDir, [".osa", "runs"]);
  if (loose.trackedModified || loose.staged) return unverified("some files were changed without being saved in git, so they may not be the ones that were tested");
  return { state: "passed", reason: null };
}
