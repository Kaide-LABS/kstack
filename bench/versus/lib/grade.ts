// Runs a task's hidden checks against a finished folder. It works on a copy, so nothing the checks do reaches what the arm left behind.
import { execFile } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseChecks } from "../../lib/evaluate.ts";
import type { CheckResult } from "../../lib/types.ts";
import type { Task } from "./types.ts";

export interface GradeTools {
  /** The Python that has mizan's packages; null when no task needs it. */
  readonly python: string | null;
  /** The cleaned, unchanged mizan the checks compare with; null when no task needs it. */
  readonly mizanBase: string | null;
}

const SKIP = new Set([".git", ".osa"]);
const GRADE_TIMEOUT_MS = 600_000;

function runChecksFile(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(command, [...args], { env, timeout: GRADE_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, killSignal: "SIGKILL" }, (_err, stdout, stderr) => resolve({ stdout, stderr }));
  });
}

/**
 * The result of every check. A folder in which the checks cannot even start (mizan no longer imports, say) fails them all: `names` lists the
 * checks then, so it is not mistaken for a broken grader.
 */
export async function grade(task: Task, repoDir: string, tools: GradeTools, names: readonly string[]): Promise<CheckResult[]> {
  const dir = await mkdtemp(join(tmpdir(), "grade-"));
  try {
    const copy = join(dir, "repo");
    await cp(repoDir, copy, { recursive: true, filter: (src) => !SKIP.has(basename(src)) || src === repoDir });
    const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: dir, PYTHONDONTWRITEBYTECODE: "1" };
    delete env["NODE_TEST_CONTEXT"];
    delete env["PYTHONPATH"];
    let result: { stdout: string; stderr: string };
    if (task.checks === "checks.mjs") result = await runChecksFile(process.execPath, [join(task.dir, task.checks), copy], env);
    else {
      if (tools.python === null || tools.mizanBase === null) throw new Error(`${task.id} needs Python and mizan`);
      result = await runChecksFile(tools.python, [join(task.dir, task.checks), copy], { ...env, CHECK_ORIGINAL: tools.mizanBase });
    }
    const checks = parseChecks(result.stdout);
    if (checks !== null) return checks;
    if (names.length === 0) throw new Error(`${task.id}: the checks printed no result. ${result.stderr.slice(-800)}`);
    return names.map((name) => ({ name, pass: false }));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

export const shareOf = (checks: readonly CheckResult[]): number => (checks.length === 0 ? 0 : checks.filter((c) => c.pass).length / checks.length);
export const regressionsOf = (checks: readonly CheckResult[]): number => checks.filter((c) => !c.pass && c.name.startsWith("regression: ")).length;
