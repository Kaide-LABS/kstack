// Runs the project's test suite on GitHub Actions instead of on this machine (opt-in: `tests.runner: "github-actions"`, see docs/osa/REMOTE_TESTS.md).
// The commit at HEAD is pushed to a NEW temporary branch (never forced, never an existing branch), the repository's own workflow runs there, the result is
// read back with the `gh` CLI, and the branch is deleted again. The runner has the same input and outcome as `runTestSuite`, so the suite gate swaps it in
// through `runTestSuiteFn`. It never starts a local test run: when the remote run cannot be read, the tests are reported as unverified with a reason.

import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { RunCancelledError } from "../domain/errors.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { cancellableSleep, currentRunCancelled, outsideCancelScope, runProcess } from "../util/exec.ts";
import { showHidden } from "../util/hidden-meaning.ts";
import { suiteOutputPath } from "../util/paths.ts";
import { redactText } from "../util/redact.ts";
import { revParse, uncommittedPaths } from "../verify/git.ts";
import { parseFailedTests } from "./failed-tests.ts";
import type { SuiteRunResult } from "./suite-results.ts";
import { appendEntry, ensureSuiteOutputIgnore, runTestSuite, type RunTestSuiteInput, type SuiteRunEntry, type TestSuiteOutcome } from "./test-runner.ts";

export type RemoteTestsSettings = OsaConfig["tests"]["remote"];

const GIT_TIMEOUT_MS = 300_000;
const GH_TIMEOUT_MS = 90_000;
const OUTPUT_TAIL_BYTES = 16 * 1024;
const MAX_FAILED_RUNS_READ = 3;
const MAX_LIST_ERRORS_IN_A_ROW = 4;
const DEFAULT_NO_RUN_GRACE_MS = 120_000;

/** What `runRemote` and the doctor need to launch `gh`: argv prefix (default `["gh"]`; tests point it at a fake). */
type GhCommand = readonly string[];

export interface RemoteSuiteOptions {
  readonly remote: RemoteTestsSettings;
  /** The `gh` program as an argv prefix. Default `["gh"]`. A test seam. */
  readonly ghCommand?: GhCommand;
  /** Milliseconds between polls. Default `remote.pollSeconds * 1000`. A test seam. */
  readonly pollMs?: number;
  /** How long a push may go without any workflow run appearing before "no run triggered" is reported. Default 2 minutes, never more than the wait. */
  readonly noRunGraceMs?: number;
  /** Environment of the `git` and `gh` processes. Default: this process's. */
  readonly env?: Readonly<Record<string, string>>;
  /** Receives a warning that does not change the result (the remote branch could not be deleted). */
  readonly onWarning?: (message: string) => void;
  readonly now?: () => Date;
}

function processEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") out[k] = v;
  return out;
}

/**
 * Removes anything token-shaped from text that may be shown to a person: two scrubs specific to GitHub and git remote output (a short GitHub token, and the
 * user-info part of a URL, which can be a bare token), then the project's one redactor (`src/util/redact.ts`) for every other secret shape. Authorization
 * headers and `token`/`bearer` values are the shared redactor's; a blanket "the word after `token`" scrub turned "the token expired" into "the token [redacted]".
 */
export function redactSecrets(text: string): string {
  return redactText(text
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g, "[redacted]")
    .replace(/(https?:\/\/)[^/@\s]+@/gi, "$1[redacted]@"));
}

function firstLines(text: string, count = 2): string {
  const lines = redactSecrets(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  return lines.slice(0, count).join(" / ");
}

function formatMinutes(ms: number): string {
  return ms >= 60_000 ? `${String(Math.round(ms / 60_000))} minutes` : `${String(Math.round(ms / 1000))} seconds`;
}

/** The temporary branch name for one remote run. `attempt` > 1 (a second run in this process for the same phase) and `rerun` add a suffix, so a name is never used twice. */
export function remoteBranchName(prefix: string, osaRunId: string, phase: number, suffix: string): string {
  return `${prefix}${osaRunId}-p${String(phase)}${suffix}`;
}

/** The lines shown in the plan-approval summary when tests run on GitHub Actions. */
export function describeRemoteTests(tests: OsaConfig["tests"]): string[] {
  if (tests.runner !== "github-actions") return [];
  const r = tests.remote;
  const workflow = r.workflow === undefined ? "any workflow the push triggers" : `the workflow ${showHidden(r.workflow)}`;
  return [
    `**Test runner:** GitHub Actions (tests.runner). Tests will run on GitHub Actions: Harnessify pushes branch \`${showHidden(r.branchPrefix)}<run id>-p<phase>\` to remote \`${showHidden(r.remote)}\` (this sends the code under test to that remote), waits up to ${formatMinutes(r.waitMs)} for ${workflow}, then deletes the branch. The command above is not run on this machine, and if the remote run cannot be read the tests are reported as unverified; they are never run locally instead.`,
  ];
}

interface CommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCommand(command: string, args: readonly string[], cwd: string, env: Readonly<Record<string, string>>, timeoutMs: number): Promise<CommandResult> {
  try {
    const raw = await runProcess({ command, args, cwd, env, timeoutMs, maxOutputBytes: 8_000_000, killTree: true });
    return { exitCode: raw.timedOut ? null : raw.exitCode, stdout: raw.stdout, stderr: raw.stderr };
  } catch (err) {
    if (err instanceof RunCancelledError) throw err;
    return { exitCode: null, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
  }
}

/** `owner/repo` (or `host/owner/repo`) taken from a remote URL, so `gh` talks to the repository of the chosen remote and not to its own guess. Null when the URL is not one GitHub serves. */
export function repoFromRemoteUrl(url: string): string | null {
  const trimmed = url.trim();
  const patterns = [/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i, /^(?:[^@/]+@)?([^:/]+):([^/]+)\/([^/]+?)(?:\.git)?\/?$/];
  for (const pattern of patterns) {
    const m = pattern.exec(trimmed);
    if (m?.[1] === undefined || m[2] === undefined || m[3] === undefined) continue;
    if (/^[A-Za-z]$/.test(m[1])) return null; // a Windows drive path such as C:\repo
    return m[1].toLowerCase() === "github.com" ? `${m[2]}/${m[3]}` : `${m[1]}/${m[2]}/${m[3]}`;
  }
  return null;
}

interface GhRun {
  readonly id: string;
  readonly status: string;
  readonly conclusion: string;
  readonly name: string;
  readonly url: string;
}

function parseRuns(stdout: string, branch: string, sha: string): GhRun[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const runs: GhRun[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    const id = typeof o["databaseId"] === "number" || typeof o["databaseId"] === "string" ? String(o["databaseId"]) : null;
    if (id === null) continue;
    if (typeof o["headSha"] === "string" && o["headSha"] !== sha) continue;
    if (typeof o["headBranch"] === "string" && o["headBranch"] !== branch) continue;
    runs.push({
      id,
      status: typeof o["status"] === "string" ? o["status"] : "",
      conclusion: typeof o["conclusion"] === "string" ? o["conclusion"] : "",
      name: typeof o["workflowName"] === "string" && o["workflowName"] !== "" ? o["workflowName"] : typeof o["name"] === "string" ? o["name"] : `run ${id}`,
      url: typeof o["url"] === "string" ? o["url"] : "",
    });
  }
  return runs;
}

const FAILING_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure"]);
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/** Removes the `job<TAB>step<TAB>timestamp ` prefix `gh run view --log` puts on each line, and colour codes, so the usual test-output parsing sees the raw line. */
export function stripGhLogPrefix(log: string): string {
  return log
    .split(/\r?\n/)
    .map((line) => {
      const parts = line.replace(/^\uFEFF/, "").split("\t");
      const body = parts.length >= 3 ? parts.slice(2).join("\t") : line;
      // eslint-disable-next-line no-control-regex
      return body.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "").replace(/\u001b\[[0-9;]*m/g, "");
    })
    .join("\n");
}

function tailOf(text: string): string {
  const bytes = Buffer.from(text, "utf8");
  return bytes.subarray(Math.max(0, bytes.length - OUTPUT_TAIL_BYTES)).toString("utf8");
}

type Attempt =
  | { readonly state: "passed" }
  | { readonly state: "failed"; readonly failedTests: string[] | null; readonly note: string; readonly log: string }
  | { readonly state: "unverified"; readonly reason: string }
  | { readonly state: "cancelled" };

/**
 * Builds the remote runner. The returned function has the shape of {@link runTestSuite}. State kept between calls is only a counter that keeps two
 * runs for the same phase from using one branch name.
 */
export function createRemoteSuiteRunner(options: RemoteSuiteOptions): (input: RunTestSuiteInput) => Promise<TestSuiteOutcome> {
  const settings = options.remote;
  const gh: GhCommand = options.ghCommand ?? ["gh"];
  const now = options.now ?? (() => new Date());
  const pollMs = options.pollMs ?? settings.pollSeconds * 1000;
  const noRunGraceMs = Math.min(options.noRunGraceMs ?? DEFAULT_NO_RUN_GRACE_MS, settings.waitMs);
  const used = new Map<string, number>();
  const warn = (message: string): void => options.onWarning?.(message);

  return async function runRemoteSuite(input: RunTestSuiteInput): Promise<TestSuiteOutcome> {
    const { repoDir, osaRunId, pin } = input;
    const env = options.env ?? processEnv();
    const startedAt = now().toISOString();
    const startedMs = Date.now();
    const common = { id: randomUUID(), kind: input.kind, phase: input.phase, phase_run_id: input.phaseRunId, command_sha256: pin.command_sha256, started_at: startedAt };

    const finish = async (entry: SuiteRunEntry): Promise<TestSuiteOutcome> => {
      await appendEntry(repoDir, osaRunId, entry);
      return { entry, changedPaths: 0 };
    };
    const unverified = (reason: string, result: SuiteRunResult = "could_not_start"): Promise<TestSuiteOutcome> =>
      finish({ ...common, tested_commit: null, result, exit_code: null, duration_ms: null, ended_at: now().toISOString(), output_log: null, note: reason });

    const [program] = pin.argv ?? [];
    if (pin.argv === null || program === undefined) return finish({ ...common, tested_commit: null, result: "no_command", exit_code: null, duration_ms: null, ended_at: startedAt, output_log: null });
    if (!pin.approved) return unverified("The test command was not approved.");

    let sha: string;
    try {
      sha = await revParse(repoDir, "HEAD");
    } catch {
      return currentRunCancelled() ? finish({ ...common, tested_commit: null, result: "cancelled", exit_code: null, duration_ms: null, ended_at: startedAt, output_log: null }) : unverified("The commit at HEAD could not be read.");
    }
    const elapsed = (): number => Math.max(0, Date.now() - startedMs);
    const cancelledEntry = (): Promise<TestSuiteOutcome> =>
      finish({ ...common, tested_commit: sha, result: "cancelled", exit_code: null, duration_ms: elapsed(), ended_at: now().toISOString(), output_log: null, note: "The run was cancelled while waiting for GitHub Actions." });

    let remoteUrl: string;
    try {
      const ghVersion = await runCommand(gh[0] ?? "gh", [...gh.slice(1), "--version"], repoDir, env, GH_TIMEOUT_MS);
      if (ghVersion.exitCode !== 0) {
        return unverified('The GitHub CLI (gh) was not found. Install it and run `gh auth login`, or set tests.runner to "local". The tests were not run.');
      }
      const auth = await runCommand(gh[0] ?? "gh", [...gh.slice(1), "auth", "status"], repoDir, env, GH_TIMEOUT_MS);
      if (auth.exitCode !== 0) return unverified("The GitHub CLI (gh) is not logged in. Run `gh auth login` (or set GH_TOKEN). The tests were not run.");

      const remote = await runCommand("git", ["remote", "get-url", settings.remote], repoDir, env, GIT_TIMEOUT_MS);
      if (remote.exitCode !== 0) return unverified(`The git remote "${settings.remote}" does not exist in this repository (tests.remote.remote). The tests were not run.`);
      remoteUrl = remote.stdout.trim();

      let dirty: readonly { readonly path: string }[] = [];
      try {
        dirty = await uncommittedPaths(repoDir, [".osa"]);
      } catch {
        dirty = [];
      }
      if (dirty.length > 0) {
        return unverified(`${String(dirty.length)} file(s) have changes that are not committed. Only the commit ${sha.slice(0, 12)} is pushed to GitHub Actions, so the tests would not cover them. Commit them first. The tests were not run.`);
      }
    } catch (err) {
      if (err instanceof RunCancelledError || currentRunCancelled()) return cancelledEntry();
      throw err;
    }

    const repoArgs = ((): string[] => {
      const repo = repoFromRemoteUrl(remoteUrl);
      return repo === null ? [] : ["--repo", repo];
    })();

    const baseName = remoteBranchName(settings.branchPrefix, osaRunId, input.phase, "");
    const nameFor = (suffix: string): string => {
      const key = `${baseName}${suffix}`;
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      return n === 1 ? key : `${key}-${String(n)}`;
    };

    const ghRun = (args: readonly string[]): Promise<CommandResult> => runCommand(gh[0] ?? "gh", [...gh.slice(1), ...args], repoDir, env, GH_TIMEOUT_MS);

    async function readFailure(runs: readonly GhRun[], branch: string): Promise<{ failedTests: string[] | null; note: string; log: string }> {
      const failedRuns = runs.filter((r) => FAILING_CONCLUSIONS.has(r.conclusion));
      const jobNames: string[] = [];
      const names: string[] = [];
      let namesKnown = true;
      const logs: string[] = [];
      for (const run of failedRuns.slice(0, MAX_FAILED_RUNS_READ)) {
        const jobs = await ghRun(["run", "view", run.id, ...repoArgs, "--json", "jobs"]);
        if (jobs.exitCode === 0) {
          try {
            const parsed = JSON.parse(jobs.stdout) as { jobs?: unknown };
            for (const job of Array.isArray(parsed.jobs) ? (parsed.jobs as unknown[]) : []) {
              const j = job as { name?: unknown; conclusion?: unknown };
              if (typeof j.name === "string" && typeof j.conclusion === "string" && FAILING_CONCLUSIONS.has(j.conclusion)) jobNames.push(j.name);
            }
          } catch {
            // job names stay unknown for this run; the run name is used instead
          }
        }
        const log = await ghRun(["run", "view", run.id, ...repoArgs, "--log-failed"]);
        if (log.exitCode === 0 && log.stdout.trim() !== "") {
          const text = stripGhLogPrefix(log.stdout);
          logs.push(`--- ${run.name} (${run.id}) ---\n${text}`);
          const parsed = parseFailedTests(text);
          if (parsed.names === null) namesKnown = false;
          else for (const n of parsed.names) if (!names.includes(n)) names.push(n);
        } else {
          namesKnown = false;
        }
      }
      if (failedRuns.length > MAX_FAILED_RUNS_READ) namesKnown = false;
      const where = failedRuns.map((r) => (r.url === "" ? `${r.name} (run ${r.id})` : `${r.name}: ${r.url}`)).join("; ");
      const jobsText = jobNames.length > 0 ? `failed job(s): ${[...new Set(jobNames)].join(", ")}` : `failed workflow run(s): ${failedRuns.map((r) => r.name).join(", ")}`;
      const note = redactSecrets(`GitHub Actions on branch ${branch}: ${jobsText}. ${where}`);
      return { failedTests: namesKnown && names.length > 0 ? names : null, note, log: redactSecrets(logs.join("\n")) };
    }

    /** Push, wait, read, delete: one remote run of the commit under its own new branch. */
    async function attempt(suffix: string): Promise<Attempt> {
      const branch = nameFor(suffix);
      const ref = `refs/heads/${branch}`;
      let pushed = false;
      try {
        const valid = await runCommand("git", ["check-ref-format", ref], repoDir, env, GIT_TIMEOUT_MS);
        if (valid.exitCode !== 0) return { state: "unverified", reason: `The branch name ${branch} is not a valid git ref; change tests.remote.branchPrefix. Nothing was pushed.` };
        const existing = await runCommand("git", ["ls-remote", "--heads", settings.remote, ref], repoDir, { ...env, GIT_TERMINAL_PROMPT: "0" }, GIT_TIMEOUT_MS);
        if (existing.exitCode !== 0) return { state: "unverified", reason: `The remote "${settings.remote}" could not be reached (${firstLines(existing.stderr) || "git ls-remote failed"}). The tests were not run.` };
        if (existing.stdout.trim() !== "") return { state: "unverified", reason: `The branch ${branch} already exists on "${settings.remote}"; Harnessify never pushes to an existing branch. The tests were not run.` };

        const push = await runCommand("git", ["push", settings.remote, `${sha}:${ref}`], repoDir, { ...env, GIT_TERMINAL_PROMPT: "0" }, GIT_TIMEOUT_MS);
        if (push.exitCode !== 0) return { state: "unverified", reason: `Pushing the test branch ${branch} to "${settings.remote}" was refused or failed (${firstLines(push.stderr) || "no message"}). The tests were not run.` };
        pushed = true;

        const polled = await poll(branch);
        if (polled.kind !== "done") return polled.kind === "cancelled" ? { state: "cancelled" } : { state: "unverified", reason: polled.reason };
        const runs = polled.runs;
        if (runs.some((r) => FAILING_CONCLUSIONS.has(r.conclusion))) {
          const failure = await readFailure(runs, branch);
          return { state: "failed", ...failure };
        }
        const cancelledRun = runs.find((r) => r.conclusion === "cancelled");
        if (cancelledRun !== undefined) return { state: "unverified", reason: `The GitHub Actions run ${cancelledRun.name} (${cancelledRun.id}) for commit ${sha.slice(0, 12)} was cancelled before it finished, so the tests are unverified.` };
        const odd = runs.find((r) => !PASSING_CONCLUSIONS.has(r.conclusion));
        if (odd !== undefined) return { state: "unverified", reason: `The GitHub Actions run ${odd.name} (${odd.id}) ended as "${odd.conclusion || "unknown"}", which is neither a pass nor a test failure, so the tests are unverified.` };
        if (!runs.some((r) => r.conclusion === "success")) return { state: "unverified", reason: `Every GitHub Actions run for commit ${sha.slice(0, 12)} was skipped, so no tests ran. The tests are unverified.` };
        return { state: "passed" };
      } catch (err) {
        if (err instanceof RunCancelledError || currentRunCancelled()) return { state: "cancelled" };
        return { state: "unverified", reason: `The remote test run failed unexpectedly (${redactSecrets(err instanceof Error ? err.message : String(err))}). The tests are unverified.` };
      } finally {
        if (pushed) {
          // Outside the cancel scope: a cancelled run must still remove its branch. A failure to delete only warns.
          try {
            const del = await outsideCancelScope(() => runCommand("git", ["push", settings.remote, "--delete", ref], repoDir, { ...env, GIT_TERMINAL_PROMPT: "0" }, GIT_TIMEOUT_MS));
            if (del.exitCode !== 0) warn(`The temporary test branch ${branch} could not be deleted from "${settings.remote}" (${firstLines(del.stderr) || "no message"}). Delete it by hand: git push ${settings.remote} --delete ${branch}`);
          } catch (err) {
            warn(`The temporary test branch ${branch} could not be deleted from "${settings.remote}" (${err instanceof Error ? redactSecrets(err.message) : "unknown error"}). Delete it by hand: git push ${settings.remote} --delete ${branch}`);
          }
        }
      }
    }

    type Polled = { readonly kind: "done"; readonly runs: GhRun[] } | { readonly kind: "unverified"; readonly reason: string } | { readonly kind: "cancelled" };

    async function poll(branch: string): Promise<Polled> {
      const waitStart = Date.now();
      let listErrors = 0;
      let previousDone: string | null = null;
      for (;;) {
        if (currentRunCancelled()) return { kind: "cancelled" };
        const args = ["run", "list", ...repoArgs, "--commit", sha, "--branch", branch, ...(settings.workflow === undefined ? [] : ["--workflow", settings.workflow]), "--limit", "50", "--json", "databaseId,status,conclusion,workflowName,name,headSha,headBranch,event,url"];
        const listed = await ghRun(args);
        if (currentRunCancelled()) return { kind: "cancelled" };
        const runs = listed.exitCode === 0 ? parseRuns(listed.stdout, branch, sha) : null;
        const sinceStart = Date.now() - waitStart;
        if (runs === null) {
          listErrors += 1;
          if (listErrors >= MAX_LIST_ERRORS_IN_A_ROW) {
            return { kind: "unverified", reason: `GitHub Actions could not be read with gh (${firstLines(listed.stderr) || "unreadable answer"}). The tests are unverified.` };
          }
        } else {
          listErrors = 0;
          if (runs.length === 0) {
            previousDone = null;
            if (sinceStart >= noRunGraceMs) {
              const which = settings.workflow === undefined ? "No workflow run" : `No run of the workflow ${settings.workflow}`;
              return {
                kind: "unverified",
                reason: `${which} started for commit ${sha.slice(0, 12)} on branch ${branch} within ${formatMinutes(noRunGraceMs)}. The repository may have no workflow that triggers on push to branches named ${settings.branchPrefix}* (a \`branches-ignore\` or \`branches\` filter in the workflow's \`on: push\` can exclude it). The tests are unverified.`,
              };
            }
          } else if (runs.every((r) => r.status === "completed")) {
            // Two identical looks in a row, so a second workflow that registers a moment after the first is not missed.
            const signature = runs.map((r) => `${r.id}:${r.conclusion}`).sort().join(",");
            if (previousDone === signature) return { kind: "done", runs };
            previousDone = signature;
          } else {
            previousDone = null;
          }
        }
        if (sinceStart >= settings.waitMs) {
          return { kind: "unverified", reason: `GitHub Actions did not finish within ${formatMinutes(settings.waitMs)} (tests.remote.waitMs), so the tests are unverified. The temporary branch was deleted; a run still going on GitHub was not cancelled.` };
        }
        try {
          await cancellableSleep(pollMs);
        } catch (err) {
          if (err instanceof RunCancelledError) return { kind: "cancelled" };
          throw err;
        }
      }
    }

    async function writeLog(entryId: string, text: string): Promise<string | null> {
      try {
        const logPath = suiteOutputPath(repoDir, osaRunId, entryId);
        await ensureSuiteOutputIgnore(dirname(logPath));
        await writeDurably(logPath, tailOf(text));
        return `.osa/runs/${osaRunId}/suite-output/${entryId}.log`;
      } catch {
        return null;
      }
    }

    const first = await attempt("");
    if (first.state === "cancelled") return cancelledEntry();
    if (first.state === "unverified") return unverified(first.reason);
    const ended = (): string => now().toISOString();
    if (first.state === "passed") {
      return finish({ ...common, tested_commit: sha, result: "passed", exit_code: null, duration_ms: elapsed(), ended_at: ended(), output_log: null, note: `GitHub Actions passed for commit ${sha.slice(0, 12)}.` });
    }

    // A failed run. A failed phase run is run once more as a whole (a remote run cannot be narrowed to the failed tests); a pass is `flaky`, never a pass.
    let failedTests = first.failedTests;
    let note = first.note;
    let log = first.log;
    let result: SuiteRunResult = "failed";
    let flakyTests: string[] | undefined;
    let rerun: SuiteRunEntry["rerun"];
    if (input.kind === "phase" && input.rerunFailed !== false) {
      const second = await attempt("-r");
      if (second.state === "cancelled") {
        return finish({ ...common, tested_commit: sha, result: "cancelled", exit_code: null, duration_ms: elapsed(), ended_at: ended(), output_log: await writeLog(common.id, log), note: "The run was cancelled during the second GitHub Actions run." });
      }
      if (second.state === "passed") {
        result = "flaky";
        flakyTests = failedTests ?? [];
        rerun = { status: "passed", note: "The whole suite was run again on GitHub Actions and passed." };
      } else if (second.state === "failed") {
        const recovered = (failedTests ?? []).filter((n) => !(second.failedTests ?? failedTests ?? []).includes(n));
        if (second.failedTests !== null && recovered.length > 0) flakyTests = recovered;
        if (second.failedTests !== null) failedTests = second.failedTests;
        note = second.note;
        log = `${log}\n=== second run ===\n${second.log}`;
        rerun = { status: "failed", note: "The whole suite was run again on GitHub Actions and failed again." };
      } else {
        rerun = { status: "could_not_start", note: `The second GitHub Actions run did not complete (${second.reason}); the first result stands.` };
      }
    }

    const entryId = common.id;
    const outputLog = await writeLog(entryId, `${note}\n\n${log}`);
    return finish({
      ...common,
      tested_commit: sha,
      result,
      exit_code: null,
      duration_ms: elapsed(),
      ended_at: ended(),
      output_log: outputLog,
      failed_tests: failedTests,
      ...(flakyTests !== undefined ? { flaky_tests: flakyTests } : {}),
      ...(rerun !== undefined ? { rerun } : {}),
      note,
    });
  };
}

/** The runner the configuration selects: the GitHub Actions runner, or `runTestSuite` for "local". The remote runner never delegates to the local one. */
export function selectSuiteRunner(
  tests: OsaConfig["tests"],
  hooks: { readonly onWarning?: (message: string) => void; /** Test seam: the `gh` program, poll interval and so on. */ readonly overrides?: Omit<RemoteSuiteOptions, "remote" | "onWarning"> } = {},
): (input: RunTestSuiteInput) => Promise<TestSuiteOutcome> {
  if (tests.runner !== "github-actions") return runTestSuite;
  return createRemoteSuiteRunner({ ...(hooks.overrides ?? {}), remote: tests.remote, ...(hooks.onWarning !== undefined ? { onWarning: hooks.onWarning } : {}) });
}

/** What the doctor reports for `tests.runner: "github-actions"`. */
export interface RemoteDoctorInfo {
  readonly runner: "github-actions";
  readonly remote: string;
  readonly gh_found: boolean;
  readonly gh_authenticated: boolean;
  readonly remote_exists: boolean;
  readonly workflows_found: boolean;
  readonly branch_prefix: string;
}

/** Checks the pieces the GitHub Actions runner needs, without pushing or running anything. Never throws; never prints a token. */
export async function checkRemoteTests(repoDir: string, tests: OsaConfig["tests"], deps: { readonly ghCommand?: GhCommand; readonly env?: Readonly<Record<string, string>> } = {}): Promise<{ readonly info: RemoteDoctorInfo; readonly lines: string[] }> {
  const gh = deps.ghCommand ?? ["gh"];
  const env = deps.env ?? processEnv();
  const run = (args: readonly string[]): Promise<CommandResult> => runCommand(gh[0] ?? "gh", [...gh.slice(1), ...args], repoDir, env, GH_TIMEOUT_MS).catch(() => ({ exitCode: null, stdout: "", stderr: "" }));
  const found = (await run(["--version"])).exitCode === 0;
  const authed = found && (await run(["auth", "status"])).exitCode === 0;
  const remote = (await runCommand("git", ["remote", "get-url", tests.remote.remote], repoDir, env, GIT_TIMEOUT_MS).catch(() => ({ exitCode: null, stdout: "", stderr: "" }))).exitCode === 0;
  let workflows = false;
  try {
    workflows = (await readdir(join(repoDir, ".github", "workflows"))).some((f) => /\.ya?ml$/i.test(f));
  } catch {
    workflows = false;
  }
  const r = tests.remote;
  const lines = [
    `tests.runner is "github-actions": gh ${found ? "found" : "NOT found (install the GitHub CLI)"}; ${found ? (authed ? "gh is logged in" : "gh is NOT logged in (run `gh auth login`)") : "login not checked"}; remote "${r.remote}" ${remote ? "exists" : "does NOT exist"}.`,
    workflows ? `Workflow files were found in .github/workflows; make sure one triggers on push to branches named ${r.branchPrefix}* (see docs/osa/REMOTE_TESTS.md).` : "No workflow file was found in .github/workflows, so a pushed test branch would trigger no run and the tests would be reported as unverified.",
  ];
  return { info: { runner: "github-actions", remote: r.remote, gh_found: found, gh_authenticated: authed, remote_exists: remote, workflows_found: workflows, branch_prefix: r.branchPrefix }, lines };
}
