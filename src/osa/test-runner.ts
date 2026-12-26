// Runs the approved test command once and records the attempt in the durable suite-run store (`.osa/runs/<id>/suite-runs.json`). Only a
// `passed` result is ever a pass (what makes one: tests-passed.ts). The command runs through `runProcess` as an argv with no shell, a scrubbed environment and a total timeout,
// and the whole process tree is killed on timeout or cancel. No stall window applies to it.

import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { z } from "zod";
import type { RawInvocationResult } from "../domain/run.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { buildWindowsCmdRelaunch, currentRunCancelled, runProcess } from "../util/exec.ts";
import { testCommandEnv } from "../util/safe-env.ts";
import { activated, pythonEnvironment } from "../util/python-env.ts";
import { listedLibraries } from "./listed-libraries.ts";
import { suiteOutputPath, suiteRunsPath } from "../util/paths.ts";
import { redactText } from "../util/redact.ts";
import { revParse, uncommittedPaths } from "../verify/git.ts";
import { SUITE_RESULTS, type SuiteRunResult } from "./suite-results.ts";
import type { TestCommandPin } from "./test-command.ts";
import { readTestRun, type MissingLibrary, type TestOutput } from "./tests-passed.ts";
import { parseFailedTests, readTestScript, rerunCommand } from "./failed-tests.ts";

const OUTPUT_TAIL_BYTES = 16 * 1024;
// Generous: the summary of a run stands at its end, and a run whose summary was cut off cannot be called a pass.
const MAX_CAPTURED_OUTPUT_BYTES = 50_000_000;
const WINDOWS_COMMAND_NOT_RECOGNISED = 9009;

const Iso = z.iso.datetime();
const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const FullCommit = z.string().regex(/^[0-9a-f]{40,64}$/);

export const SuiteRunEntry = z.strictObject({
  id: z.uuid(),
  kind: z.enum(["baseline", "phase"]),
  phase: z.number().int().nonnegative(),
  phase_run_id: z.uuid().nullable(),
  tested_commit: FullCommit.nullable(),
  result: z.enum(SUITE_RESULTS),
  exit_code: z.number().int().nullable(),
  duration_ms: z.number().nonnegative().nullable(),
  started_at: Iso,
  ended_at: Iso,
  command_sha256: Sha256.nullable(),
  output_log: z.string().nullable(),
  /** Names of the failing tests read from the output; `null` when the output could not be read that way. Absent on entries from before this field. */
  failed_tests: z.array(z.string()).nullable().optional(),
  /** Tests that failed in the first run and passed when run again alone. Present only when there were some. */
  flaky_tests: z.array(z.string()).optional(),
  /** What the re-run of the failed tests did (SS2). `skipped` carries why the failed tests could not be selected. */
  rerun: z.strictObject({ status: z.enum(["passed", "failed", "skipped", "could_not_start"]), note: z.string() }).optional(),
  /** Tests the runner skipped, read from its output. Present only when there were some. */
  skipped_tests: z.number().int().positive().optional(),
  /** A plain-language note about the run: for a GitHub Actions run, the failed jobs, or why the tests are unverified; for a local one, only which test program or library is missing. */
  note: z.string().optional(),
});
export type SuiteRunEntry = z.infer<typeof SuiteRunEntry>;

export const SuiteRunStore = z.strictObject({
  schema_version: z.literal(1),
  run_id: z.uuid(),
  runs: z.array(SuiteRunEntry),
});
export type SuiteRunStore = z.infer<typeof SuiteRunStore>;

export class SuiteRunStoreError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`The test-suite store ${path} ${problem}; it was left unchanged`);
    this.path = path;
  }
}

export interface RunTestSuiteInput {
  readonly repoDir: string;
  readonly osaRunId: string;
  readonly pin: TestCommandPin;
  readonly kind: "baseline" | "phase";
  readonly phase: number;
  readonly phaseRunId: string | null;
  readonly runProcessFn?: typeof runProcess;
  readonly now?: () => Date;
  /** Run only the failed tests once more before judging a failed phase run (default true; baselines are never re-run). */
  readonly rerunFailed?: boolean;
  readonly env?: Readonly<Record<string, string>>;
}

export interface TestSuiteOutcome {
  readonly entry: SuiteRunEntry;
  /** Paths outside `.osa/` that became uncommitted while the command ran. The files are left in place; OSA never deletes them. */
  readonly changedPaths: number;
  /** The files were exactly those of `tested_commit` when the command started. Absent when that is not known. */
  readonly clean?: boolean;
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

/** The store of this run, or null when it has none yet. Throws {@link SuiteRunStoreError} when the file exists but does not parse. */
export async function readSuiteRuns(repoDir: string, osaRunId: string): Promise<SuiteRunStore | null> {
  const path = suiteRunsPath(repoDir, osaRunId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return null;
    throw new SuiteRunStoreError(path, "could not be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SuiteRunStoreError(path, "is not valid JSON");
  }
  const checked = SuiteRunStore.safeParse(parsed);
  if (!checked.success) throw new SuiteRunStoreError(path, "does not match the test-suite schema");
  return checked.data;
}

export async function appendEntry(repoDir: string, osaRunId: string, entry: SuiteRunEntry): Promise<void> {
  const existing = await readSuiteRuns(repoDir, osaRunId);
  const store: SuiteRunStore = { schema_version: 1, run_id: osaRunId, runs: [...(existing?.runs ?? []), entry] };
  await writeDurably(suiteRunsPath(repoDir, osaRunId), `${JSON.stringify(SuiteRunStore.parse(store), null, 2)}\n`);
}

function processEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") out[k] = v;
  return out;
}

async function headOrNull(repoDir: string): Promise<string | null> {
  try {
    return await revParse(repoDir, "HEAD");
  } catch {
    return null;
  }
}

async function uncommittedSet(repoDir: string): Promise<Set<string> | null> {
  try {
    return new Set((await uncommittedPaths(repoDir, [".osa"])).map((p) => p.path));
  } catch {
    return null;
  }
}

function envValue(env: Readonly<Record<string, string>>, name: string): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === name);
  return key === undefined ? "" : (env[key] ?? "");
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `program` names a file the spawn can reach. On Windows a command that is missing makes the `cmd.exe` relaunch exit 1, which cannot
 * be told apart from a test that fails, so a missing program is detected here, before anything is spawned.
 */
export async function isResolvable(program: string, env: Readonly<Record<string, string>>): Promise<boolean> {
  if (program.includes("/") || program.includes("\\")) return isFile(program);
  const exts = process.platform === "win32" ? ["", ...envValue(env, "PATHEXT").split(";").filter((e) => e !== "")] : [""];
  for (const dir of envValue(env, "PATH").split(delimiter).filter((d) => d !== "")) {
    for (const ext of exts) {
      if (await isFile(join(dir, program + ext))) return true;
    }
  }
  return false;
}

/**
 * Windows only. A bare program name that PATH and PATHEXT resolve to a `.cmd` or `.bat` shim, returned as its absolute path. Node cannot spawn
 * a shim directly, so the caller runs it through `cmd.exe`, which sets `%~dp0` to the shim's own folder.
 */
export async function cmdShimPath(program: string, env: Readonly<Record<string, string>>): Promise<string | null> {
  if (process.platform !== "win32" || program.includes("/") || program.includes("\\") || /\.exe$/i.test(program)) return null;
  const exts = envValue(env, "PATHEXT").split(";").filter((e) => /^\.(cmd|bat)$/i.test(e));
  for (const dir of envValue(env, "PATH").split(delimiter).filter((d) => d !== "")) {
    for (const ext of exts) {
      const candidate = join(dir, `${program}${ext}`);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Windows only. `npm` there is a `.cmd` shim that finds npm-cli through `%~dp0`; relaunched through `cmd.exe` with the project as the working
 * directory, that resolves to the project and npm fails to start. So `npm` is run as `node <install>\node_modules\npm\bin\npm-cli.js <args>`,
 * with the install taken from the `npm.cmd` the same PATH lookup finds, and the `node.exe` beside it as the shim itself would use. Anything
 * else, and any install that does not have that layout, is returned unchanged. The pinned argv is not touched; this changes only the spawn.
 */
export async function npmLaunch(program: string, args: readonly string[], env: Readonly<Record<string, string>>): Promise<{ command: string; args: readonly string[] }> {
  const unchanged = { command: program, args };
  if (process.platform !== "win32") return unchanged;
  const name = program.toLowerCase();
  if (name !== "npm" && name !== "npm.cmd") return unchanged;
  for (const dir of envValue(env, "PATH").split(delimiter).filter((d) => d !== "")) {
    if (!(await isFile(join(dir, "npm.cmd")))) continue;
    const cli = join(dir, "node_modules", "npm", "bin", "npm-cli.js");
    if (!(await isFile(cli))) return unchanged;
    const nodeBeside = join(dir, "node.exe");
    return { command: (await isFile(nodeBeside)) ? nodeBeside : process.execPath, args: [cli, ...args] };
  }
  return unchanged;
}

const notInstalled = (program: string): string => `\`${program.replace(/[^\w./@ -]/g, "").slice(0, 100)}\`, which the test command needs, is not installed on this computer`;

const libraryMissing = (name: string): string => `the library \`${name}\`, which the project lists as a dependency, is not installed where the tests ran`;

function classify(raw: RawInvocationResult | null, cancelled: boolean, isListed: MissingLibrary): { readonly result: SuiteRunResult; readonly read: TestOutput | null } {
  const result = withoutOutput(raw, cancelled);
  if (result !== null || raw === null || raw.exitCode === null) return { result: result ?? "failed", read: null };
  const read = readTestRun(`${raw.stdout}\n${raw.stderr}`, raw.exitCode, isListed);
  return { result: read.result, read };
}

/** The result of a run whose output says nothing about it; null when the output must be read. */
function withoutOutput(raw: RawInvocationResult | null, cancelled: boolean): SuiteRunResult | null {
  if (cancelled) return "cancelled";
  if (raw === null) return "could_not_start";
  if (raw.timedOut) return "timed_out";
  if (raw.exitCode === null && raw.signal === null) return "could_not_start";
  if (process.platform === "win32" && raw.exitCode === WINDOWS_COMMAND_NOT_RECOGNISED) return "could_not_start";
  return raw.exitCode === null ? "failed" : null;
}

export async function ensureSuiteOutputIgnore(outputDir: string): Promise<void> {
  const ignorePath = join(outputDir, ".gitignore");
  try {
    await stat(ignorePath);
    return;
  } catch (err) {
    if (!isNotFound(err)) return;
  }
  await writeDurably(ignorePath, "*\n");
}

function outputTail(raw: RawInvocationResult): string {
  // Redacted BEFORE the tail is cut: a key cut in half is too short for any rule to recognise. The failed-test names are read from the raw output, not from this file.
  const bytes = Buffer.from(redactText(raw.stdout + raw.stderr), "utf8");
  return bytes.subarray(Math.max(0, bytes.length - OUTPUT_TAIL_BYTES)).toString("utf8");
}

/**
 * Runs the pinned command once and appends the attempt to the store. Never throws for a test outcome: every outcome is an entry. Throws only
 * when the store itself cannot be read or written, and the caller decides what that means.
 */
export async function runTestSuite(input: RunTestSuiteInput): Promise<TestSuiteOutcome> {
  const { repoDir, osaRunId, pin } = input;
  const now = input.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const common = {
    id: randomUUID(),
    kind: input.kind,
    phase: input.phase,
    phase_run_id: input.phaseRunId,
    command_sha256: pin.command_sha256,
    started_at: startedAt,
  };
  const unspawned = async (result: SuiteRunResult, note?: string): Promise<TestSuiteOutcome> => {
    const entry: SuiteRunEntry = { ...common, tested_commit: null, result, exit_code: null, duration_ms: null, ended_at: startedAt, output_log: null, ...(note !== undefined ? { note } : {}) };
    await appendEntry(repoDir, osaRunId, entry);
    return { entry, changedPaths: 0 };
  };

  const [program] = pin.argv ?? [];
  if (pin.argv === null || program === undefined) return unspawned("no_command");
  if (!pin.approved) return unspawned("could_not_start");
  // With NODE_TEST_CONTEXT (KStack itself started by a test) `node --test` would run nothing.
  const { NODE_TEST_CONTEXT: _outer, ...own } = testCommandEnv(input.env ?? processEnv());
  // Python would leave __pycache__ folders in the person's project, and go would repeat a result it kept from somebody else's run,
  // and without -v not say whether a test ran or was skipped.
  const base = { ...own, PYTHONDONTWRITEBYTECODE: "1", GOFLAGS: `${own["GOFLAGS"] ?? ""} -count=1 -v`.trim() };
  // A project keeps its libraries in its own .venv or venv: the tests need that Python, not the computer's.
  const env = activated(base, await pythonEnvironment(repoDir));
  if (!(await isResolvable(program, env))) return unspawned("could_not_start", notInstalled(program));

  const tested = await headOrNull(repoDir);
  if (tested === null) return unspawned(currentRunCancelled() ? "cancelled" : "could_not_start");

  const before = await uncommittedSet(repoDir);
  const execute = async (argvToRun: readonly string[]): Promise<RawInvocationResult | null | "unspawnable"> => {
    const [prog, ...progArgs] = argvToRun;
    if (prog === undefined) return null;
    try {
      const npm = await npmLaunch(prog, progArgs, env);
      const shim = npm.command === prog ? await cmdShimPath(prog, env) : null;
      const launch =
        shim === null
          ? { ...npm, verbatim: false }
          : { command: "cmd.exe", args: buildWindowsCmdRelaunch(shim, progArgs) ?? [], verbatim: true };
      if (launch.verbatim && launch.args.length === 0) return "unspawnable";
      return await (input.runProcessFn ?? runProcess)({
        command: launch.command,
        args: launch.args,
        cwd: repoDir,
        env,
        timeoutMs: pin.timeout_ms,
        maxOutputBytes: MAX_CAPTURED_OUTPUT_BYTES,
        killTree: true,
        projectCommand: true,
        ...(launch.verbatim ? { windowsVerbatimArguments: true } : {}),
      });
    } catch {
      return null;
    }
  };
  const first = await execute(pin.argv);
  if (first === "unspawnable") return unspawned("could_not_start");
  const raw: RawInvocationResult | null = first;
  const endedAt = now().toISOString();
  const isListed = await listedLibraries(repoDir);
  const { result: firstResult, read } = classify(raw, currentRunCancelled(), isListed);
  let result = firstResult;

  const changedPaths = [...((await uncommittedSet(repoDir)) ?? [])].filter((p) => before?.has(p) !== true).length;

  let outputLog: string | null = null;
  if (raw !== null) {
    try {
      const logPath = suiteOutputPath(repoDir, osaRunId, common.id);
      await ensureSuiteOutputIgnore(dirname(logPath));
      await writeDurably(logPath, outputTail(raw));
      outputLog = `.osa/runs/${osaRunId}/suite-output/${common.id}.log`;
    } catch {
      outputLog = null;
    }
  }

  // SS3: which tests failed, read from the output. SS2: a failed phase run is judged only after the failed tests alone were run once more.
  let failedTests: string[] | null | undefined;
  let flakyTests: string[] | undefined;
  let rerun: SuiteRunEntry["rerun"];
  if (raw !== null && (result === "failed" || result === "timed_out")) {
    const parsed = parseFailedTests(raw.stdout + raw.stderr);
    failedTests = parsed.names === null ? null : [...parsed.names];
    if (result === "failed" && input.kind === "phase" && input.rerunFailed !== false) {
      const plan = rerunCommand(pin.argv, failedTests ?? [], await readTestScript(repoDir));
      if (plan.argv === null) {
        rerun = { status: "skipped", note: `The failed tests were not run again: ${plan.note}.` };
      } else {
        const second = await execute(plan.argv);
        const secondResult = second === "unspawnable" ? "could_not_start" : classify(second, currentRunCancelled(), isListed).result;
        if (secondResult === "passed") {
          result = "flaky";
          flakyTests = failedTests ?? [];
          rerun = { status: "passed", note: "Only the failed tests were run again and they passed." };
        } else if (secondResult === "failed" && second !== null && second !== "unspawnable") {
          const again = parseFailedTests(second.stdout + second.stderr);
          const still = again.names ?? failedTests ?? [];
          const recovered = (failedTests ?? []).filter((n) => !still.includes(n));
          if (again.names !== null && recovered.length > 0) flakyTests = recovered;
          if (again.names !== null) failedTests = [...again.names];
          rerun = { status: "failed", note: "Only the failed tests were run again and they failed again." };
        } else {
          rerun = { status: "could_not_start", note: `The re-run of the failed tests did not complete (${secondResult}); the first result stands.` };
        }
      }
    }
  }

  const entry: SuiteRunEntry = {
    ...common,
    tested_commit: tested,
    result,
    exit_code: raw?.exitCode ?? null,
    duration_ms: raw?.durationMs ?? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)),
    ended_at: endedAt,
    output_log: outputLog,
    ...(failedTests !== undefined ? { failed_tests: failedTests } : {}),
    ...(flakyTests !== undefined ? { flaky_tests: flakyTests } : {}),
    ...(rerun !== undefined ? { rerun } : {}),
    ...(read !== null && read.skipped > 0 ? { skipped_tests: read.skipped } : {}),
    ...(read !== null && read.missing !== null ? { note: read.library ? libraryMissing(read.missing) : notInstalled(read.missing) } : {}),
  };
  await appendEntry(repoDir, osaRunId, entry);
  return { entry, changedPaths, clean: before?.size === 0 };
}
