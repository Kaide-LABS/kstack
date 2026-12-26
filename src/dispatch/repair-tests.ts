// The one repair turn after two builders' halves were joined (docs/osa/TWO_BUILDERS_PLAN.md, sections 2 and 4): the stricter note it gets, and the list of every
// test file it changed, made by plain code from git, for the reviewer. A repair that bends a test to make it pass is the risk here: nothing is refused,
// because an honest repair may have to correct a test, but nothing of it stays unseen either. Only used on the joined work of parts.

import { runProcess } from "../util/exec.ts";
import { projectNames } from "../verify/git.ts";
import type { PhaseSuiteGate } from "./suite-gate-types.ts";

const GIT_TIMEOUT_MS = 60_000;
/** The most characters of one file's difference, and of all differences together, that the reviewer's prompt carries. */
const FILE_DIFF_CHARS = 6_000;
const ALL_DIFF_CHARS = 24_000;
/** The most file names in one line of the note or of a warning. */
const NAMED_FILES = 30;

const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__|specs?|e2e|test[-_]?data|__fixtures__|fixtures?|__snapshots__|snapshots?|goldens?)\//i;
const TEST_NAME = /(?:^|[._-])(?:tests?|specs?|golden|snap|snapshots?|conftest)(?:[._-]|$)/i;
/** `ParserTest.java`, `ParserTests.cs`, `ParserSpec.scala`. */
const TEST_CLASS_NAME = /[a-z0-9](?:Tests?|Spec)\.[A-Za-z]+$/;
/** What switches a test off, in the test tools of common languages. */
const SKIP_MARK =
  /\b(?:it|test|describe|suite|context)\s*\.\s*(?:skip|todo|only|fixme|skipIf|failing)\b|\bx(?:it|describe|test|specify)\s*\(|\b(?:skip|todo)\s*:\s*(?:true|["'`])|@(?:Ignore|Disabled)\b|@?pytest\.(?:mark\.)?(?:skip|skipif|xfail)\b|@unittest\.(?:skip|expectedFailure)|\b(?:t|b)\.Skip(?:f|Now)?\(|#\[ignore|\[(?:Ignore|Fact\(Skip)|\bself\.skipTest\(/;

/** A line that checks something, in the test tools of common languages. */
const CHECK_LINE = /\b(?:assert\w*|expect\w*|should\w*|verify\w*)\b|\brequire\.\w+\(|\b(?:t|b)\.(?:Error|Fatal|is|true|false|deepEqual|equal)\w*\(/i;

/** True when a path looks like a test, a fixture or a recorded output, in any common language, by its name alone. Harnessify's own folders never do. Pure. */
export function looksLikeTestFile(path: string): boolean {
  if (/^(?:runs|\.osa)\//.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  return TEST_FOLDER.test(path) || TEST_NAME.test(name) || TEST_CLASS_NAME.test(name);
}

export interface RepairedTestFile {
  readonly path: string;
  readonly change: "added" | "changed" | "deleted";
  /** Lines added and removed; null for a file git treats as binary. */
  readonly added: number | null;
  readonly removed: number | null;
  /** Lines the repair added that switch a test off (`test.skip`, `@Disabled`, ...). */
  readonly skipMarks: number;
  /** Lines the repair took away or replaced that check something (`assert`, `expect`, ...). */
  readonly removedChecks: number;
  /** Named in an `After joining:` line of the plan: a change was to be expected, but not one that makes the test check less (see {@link needsALook}). */
  readonly expected: boolean;
  readonly diff: string;
}

export interface RepairedTests {
  /** The joined work the repair started from, and the commit it ended at. */
  readonly from: string;
  readonly to: string;
  /** Every test file the repair changed: unexpected ones first, and of those the deleted ones first. */
  readonly tests: readonly RepairedTestFile[];
  /** Every other file the repair changed, so a test with an unusual name is not hidden. */
  readonly others: readonly string[];
}

async function git(repoDir: string, args: readonly string[]): Promise<string> {
  const r = await runProcess({ command: "git", args, cwd: repoDir, timeoutMs: GIT_TIMEOUT_MS });
  if (r.exitCode !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout;
}

/**
 * What the commits `from`..`to` changed, split into test files with their difference and the rest. `expected` are the paths of the plan's `After joining:` lines;
 * such a file counts as a test whatever its name is. A rename shows as a deletion and an addition. Reads git only.
 */
export async function repairedTests(input: { readonly repoDir: string; readonly from: string; readonly to: string; readonly expected: readonly string[] }): Promise<RepairedTests> {
  const { repoDir, from, to } = input;
  const plain = ["--no-renames", "--no-ext-diff", "--no-textconv", "--no-color"];
  const nameOf = await projectNames(repoDir);
  const fields = (await git(repoDir, ["diff", "--name-status", ...plain, "-z", `${from}..${to}`])).split("\0");
  const awaited = input.expected.map((p) => p.toLowerCase());
  const tests: RepairedTestFile[] = [];
  const others: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, top] = [fields[i] as string, fields[i + 1] as string];
    const path = nameOf(top);
    if (/^(?:runs|\.osa)\//.test(path)) continue;
    const expected = awaited.some((e) => path.toLowerCase() === e || path.toLowerCase().startsWith(`${e}/`));
    if (!expected && !looksLikeTestFile(path)) {
      others.push(path);
      continue;
    }
    const diff = await git(repoDir, ["diff", ...plain, `${from}..${to}`, "--", `:(top,literal)${top}`]);
    const count = /^(\d+|-)\t(\d+|-)\t/.exec(await git(repoDir, ["diff", "--numstat", ...plain, `${from}..${to}`, "--", `:(top,literal)${top}`]));
    const lines = (n: string | undefined): number | null => (n === undefined || n === "-" ? null : Number(n));
    tests.push({
      path,
      change: status.startsWith("A") ? "added" : status.startsWith("D") ? "deleted" : "changed",
      added: lines(count?.[1]),
      removed: lines(count?.[2]),
      skipMarks: diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++") && SKIP_MARK.test(l)).length,
      removedChecks: diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---") && CHECK_LINE.test(l)).length,
      expected,
      diff,
    });
  }
  const rank = (t: RepairedTestFile): number => (needsALook(t) ? 0 : 4) + (t.change === "deleted" ? 0 : t.skipMarks > 0 ? 1 : 2);
  tests.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  return { from, to, tests, others };
}

/**
 * True for a changed test file that the plan's `After joining:` line does not explain: one it does not name, and one it names that was deleted, switched off or
 * lost lines that check something. The waiting test is the only check that the halves fit, so naming it in the plan must not hide that it was made weaker. Pure.
 */
function needsALook(t: RepairedTestFile): boolean {
  return !t.expected || t.change === "deleted" || t.skipMarks > 0 || t.removedChecks > 0;
}

function named(paths: readonly string[]): string {
  return `${paths.slice(0, NAMED_FILES).join(", ")}${paths.length > NAMED_FILES ? ` and ${String(paths.length - NAMED_FILES)} more` : ""}`;
}

/** `src/a.test.ts: changed, +3 -5, 1 line that switches a test off`. Pure. */
function headLine(t: RepairedTestFile): string {
  const size = t.added === null || t.removed === null ? "binary" : `+${String(t.added)} -${String(t.removed)}`;
  const skips = t.skipMarks === 0 ? "" : `, ${String(t.skipMarks)} added line${t.skipMarks === 1 ? "" : "s"} that switch${t.skipMarks === 1 ? "es" : ""} a test off`;
  const checks = t.change === "deleted" || t.removedChecks === 0 ? "" : `, ${String(t.removedChecks)} line${t.removedChecks === 1 ? "" : "s"} that check${t.removedChecks === 1 ? "s" : ""} something removed or replaced`;
  return `${t.path}: ${t.change === "deleted" ? "DELETED" : t.change}, ${size}${skips}${checks}`;
}

/** The reviewer's paragraph about the repair: every changed test file with its difference, the expected ones marked. Pure. */
export function repairedTestsNote(r: RepairedTests): string {
  const lines = [
    `REPAIR AFTER JOINING: the first test run on the joined work of the two builders was red, and one repair turn ran. KStack compared ${r.from} with ${r.to} itself; what follows does not come from that turn.`,
  ];
  if (r.tests.length === 0) lines.push("The repair changed no test file.");
  else {
    lines.push(
      `The repair changed ${r.tests.length === 1 ? "this test file" : `these ${String(r.tests.length)} test files`}. For each one that is not marked as expected, check against the plan's own words that the test was wrong and not the code. ` +
        "A test that was deleted, switched off or made weaker without the plan asking for it is a defect of the repair: put the test back, fix the code instead, and report it. For an expected one, read whether the new content is right.",
    );
    let left = ALL_DIFF_CHARS;
    for (const t of r.tests) {
      lines.push(`- ${headLine(t)}${!t.expected ? "" : needsALook(t) ? " (the plan names it in an 'After joining:' line, but the plan does not ask for a test that checks less: judge it like one that is not expected)" : " (EXPECTED: the plan names it in an 'After joining:' line)"}`);
      const room = Math.max(0, Math.min(FILE_DIFF_CHARS, left));
      const shown = t.diff.slice(0, room).trimEnd();
      left -= shown.length;
      if (shown !== "") lines.push(shown);
      if (shown.length < t.diff.trimEnd().length) lines.push(`...[cut here; the whole difference: git diff ${r.from} ${r.to} -- ${t.path}]...`);
    }
  }
  if (r.others.length > 0) lines.push(`Other files the repair changed: ${named(r.others)}.`);
  return lines.join("\n");
}

/** One line for the person when the repair changed a test file the plan did not name, or made one it names weaker; else null. Pure. */
export function repairedTestsWarning(phase: number, r: RepairedTests): string | null {
  const surprising = r.tests.filter(needsALook);
  if (surprising.length === 0) return null;
  return `Phase ${String(phase)}: the repair after the two builders' work was joined changed test files: ${named(surprising.map(headLine))}. The reviewer was given each difference to check.`;
}

/** What the repair turn after joining is told on top of the usual fix notice. `expected` are the paths of the plan's `After joining:` lines. Pure. */
export function joinedRepairNote(expected: readonly string[]): string {
  return [
    "THE WORK OF TWO BUILDERS WAS JUST JOINED, and this was the first test run on all of it. Each builder worked alone, so a red test can mean that the code is wrong or that the test was written on a misreading of the plan.",
    "For EACH red test, first find the sentence of the plan that decides it (an acceptance criterion, the contract between the parts, or the part's own section). Then fix the side that contradicts that sentence.",
    'In your hand-over record\'s work_done, write one entry per red test in this form: RED TEST <name>: <the code | the test> was wrong; the plan says "<the sentence, quoted word for word>"; <what you changed>.',
    "Never delete a test, skip it, or loosen what it checks to make it pass. Change a test only where the plan's own words contradict it, and then make it check what the plan says. If the plan does not decide it, keep the test and change the code.",
    ...(expected.length > 0 ? [`The plan names these files for the time after joining, so changing them is expected where they record output or need both parts: ${named(expected)}. The rules above hold for them too.`] : []),
    "KStack lists every test file you change, with the difference, for the reviewer.",
  ].join(" ");
}

/** The tests that waited for the joining, as they are at a commit: those that nobody wrote (or that are empty), and those with a line that switches a test off. */
export interface WaitedTests {
  readonly missing: readonly string[];
  readonly switchedOff: readonly string[];
}

/** Reads {@link WaitedTests} from git. A folder is there when it holds one file that is not empty. Letter case is ignored, as everywhere declarations are compared. */
export async function waitedTests(repoDir: string, commit: string, waiting: readonly string[]): Promise<WaitedTests> {
  if (waiting.length === 0) return { missing: [], switchedOff: [] };
  // `<mode> blob <id> <size>\t<path>`, with paths from the project's folder.
  const files = (await git(repoDir, ["ls-tree", "-r", "-l", "-z", commit])).split("\0").flatMap((line) => {
    const m = /^\d+ blob [0-9a-f]+ +(\d+)\t([\s\S]+)$/.exec(line);
    return m === null || m[1] === "0" ? [] : [m[2] as string];
  });
  const missing: string[] = [];
  const switchedOff: string[] = [];
  for (const path of waiting) {
    const wanted = path.toLowerCase();
    const found = files.filter((f) => f.toLowerCase() === wanted || f.toLowerCase().startsWith(`${wanted}/`));
    if (found.length === 0) missing.push(path);
    for (const file of found) if (looksLikeTestFile(file) && SKIP_MARK.test(await git(repoDir, ["cat-file", "blob", `${commit}:./${file}`]))) switchedOff.push(file);
  }
  return { missing, switchedOff };
}

/**
 * The test-suite gate of joined work: a green test run counts as red while a test that waited for the joining is not there, because then the one check that the
 * halves fit did not run. So the one repair turn has to write it, and work that still lacks it ends as not passed. `told` gets a sentence for the person, once.
 */
export function gateWithWaitedTests(gate: PhaseSuiteGate, repoDir: string, waiting: readonly string[], told: (sentence: string) => void): PhaseSuiteGate {
  if (waiting.length === 0) return gate;
  let said = "";
  return {
    ...(gate.sameCodeState !== undefined ? { sameCodeState: (a: string, b: string) => (gate.sameCodeState as NonNullable<PhaseSuiteGate["sameCodeState"]>)(a, b) } : {}),
    ...(gate.willRun !== undefined ? { willRun: () => gate.willRun?.() === true } : {}),
    verify: async (input) => {
      const verdict = await gate.verify(input);
      const green = verdict.kind === "passed" || verdict.kind === "flaky";
      // A command that found no test, or could not start, says nothing about the halves either; that must not hide that their one common test is missing.
      if (!green && !(verdict.kind === "unverified" && (verdict.reason === "no_tests" || verdict.reason === "could_not_start"))) return verdict;
      const commit = green ? verdict.testedCommit : (await git(repoDir, ["rev-parse", "HEAD"])).trim();
      const { missing } = await waitedTests(repoDir, commit, waiting);
      if (missing.length === 0) return verdict;
      const which = `${missing.length === 1 ? "the test file" : "the test files"} ${named(missing)}`;
      const note = `${green ? "The other tests passed, but the plan" : "The plan"} names ${which} for the time after joining, and nobody has written ${missing.length === 1 ? "it" : "them"}, so nothing checked that the two halves fit.`;
      if (said !== note) told(`${note} KStack does not count that as passed.`);
      said = note;
      return { kind: "not_passed", testedCommit: commit, result: "failed", entryId: green ? verdict.entryId : "", logPath: null, baseline: "new", failedTests: missing, newFailures: missing, rerunNote: note, note, waitedMissing: missing };
    },
  };
}

/** The fix notice when only tests that waited for the joining are missing ({@link gateWithWaitedTests}). Pure. */
export function missingTestsFixNote(missing: readonly string[], commit: string | null): string {
  return (
    `FIX NOTICE: KStack ran the project's test command at commit ${commit ?? "(unknown commit)"}. No test there failed, but the plan names these test files for the time after joining and they are not there, or are empty: ${named(missing)}. ` +
    "Write them now from the plan's own words and the contract between the parts, run them, fix the code where they show that the two halves do not fit, and commit. Do not change the test command or package.json scripts.test."
  );
}

/** The reviewer's paragraph about waiting tests that the builder wrote switched off, or null. Pure. */
export function switchedOffNote(files: readonly string[]): string | null {
  return files.length === 0 ? null : `TESTS THAT WAITED, SWITCHED OFF: the plan has these test files run once the parts are joined, and KStack found lines in them that switch a test off: ${named(files)}. A green test run says nothing about such a test. Switch it on unless the plan's own words ask for it, run it, and report it.`;
}

/** For a reviewer who reads one part before the parts are joined. Pure. */
export function waitingTestsReviewNote(files: readonly string[]): string {
  return `TESTS THAT WAIT: these test files of the part need the work of both parts, so they cannot pass in this worktree: ${named(files)}. Read them, but do not run them, and do not report or "fix" that they fail here. They run once the parts are joined.`;
}
