// The loop: does the planned runs that are not done yet, one at a time, and saves after each.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { CheckResult } from "../../lib/types.ts";
import { MODEL } from "./arms.ts";
import { grade, shareOf } from "./grade.ts";
import { keyOf, planRuns } from "./plan.ts";
import type { Planned } from "./plan.ts";
import { PRETEND_KSTACK, stage } from "./pretend.ts";
import type { World } from "./pretend.ts";
import { stopAll } from "./process.ts";
import { renderReport } from "./report.ts";
import { RefusedError, claim, loadResults, mark, release, resumable, saveResults } from "./results.ts";
import type { ResultsFile, Settings } from "./results.ts";
import { RULE } from "./rule.ts";
import { AccountStopped, LIMIT_MIN, runArm } from "./run-arm.ts";
import { canaryOf, tasksFingerprint, writeSolution } from "./tasks.ts";
import type { Row, Task } from "./types.ts";
import { prepareShared } from "./workspace.ts";

export interface VersusOptions {
  readonly out: string;
  /** Working folder outside the repository. */
  readonly root: string;
  /** Every task there is, and which of them to run. */
  readonly tasks: readonly Task[];
  readonly repeats: number;
  readonly seed: string;
  readonly claude: string;
  readonly claudeVersion: string;
  readonly mizanDir: string | null;
  /** null: the real thing. */
  readonly pretend: { readonly world: World; readonly realKstack: boolean; readonly limitMs?: number } | null;
  readonly keepFolders?: boolean;
  readonly say: (line: string) => void;
  /** Tests only: called after each saved run; false stops the loop as a stop between two runs would. */
  readonly afterRun?: (row: Row) => boolean;
}
export interface VersusResult {
  readonly file: ResultsFile;
  readonly report: string;
  readonly ended: "complete" | "account" | "stopped";
}

export async function runVersus(o: VersusOptions): Promise<VersusResult> {
  const root = o.root;
  const left = await claim(o.out, root);
  let token: string | null = null;
  const onSignal = (sig: NodeJS.Signals): void => {
    o.say(`stopped by ${sig}; the run in progress is thrown away, everything before it is saved`);
    void (token === null ? Promise.resolve() : stopAll(token)).then(() => release(o.out)).finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    if (left?.token != null) {
      o.say("cleaning up after a run that was cut off");
      await stopAll(left.token);
      await rm(join(left.root, left.token), { recursive: true, force: true });
    }
    const usesMizan = o.tasks.some((t) => t.base === "mizan");
    const realKstack = o.pretend === null || o.pretend.realKstack;
    const shared = await prepareShared({ root, claude: o.claude, mizanDir: usesMizan ? o.mizanDir : null, kstack: realKstack });
    const settings: Settings = {
      mode: o.pretend === null ? "real" : `pretend ${o.pretend.world}`,
      model: MODEL, seed: o.seed, limits_min: LIMIT_MIN, tasks_fingerprint: await tasksFingerprint(), kstack_build: shared.kstackBuild, claude_version: o.claudeVersion, rule: RULE,
    };
    const found = await loadResults(o.out);
    const rows = resumable(found, settings);
    const plan = planRuns(o.tasks.map((t) => t.id), o.repeats, o.seed);
    const done = new Set(rows.map(keyOf));
    const todo = plan.filter((p) => !done.has(keyOf(p)));
    // Rows of an earlier, smaller or other plan stay in the file and are reported with the rest.
    const tasksInFile = [...new Set([...o.tasks.map((t) => t.id), ...rows.map((r) => r.task)])];
    const save = async (): Promise<{ file: ResultsFile; report: string }> => {
      const remaining = plan.filter((p) => !done.has(keyOf(p))).length;
      const file: ResultsFile = { schema_version: 1, settings, plan: { tasks: tasksInFile, repeats: o.repeats }, status: { complete: remaining === 0, runs_done: rows.length, runs_planned: rows.length + remaining }, rows };
      const report = renderReport(file, o.tasks);
      await saveResults(o.out, file, report);
      return { file, report };
    };
    if (todo.length === 0) return { ...(await save()), ended: "complete" };
    if (rows.length > 0) o.say(`${String(rows.length)} run(s) are already done and stay; ${String(todo.length)} to go`);

    // The reference solutions are graded first: a check that cannot pass on this machine must stop the test now, not spoil it.
    const names = new Map<string, string[]>();
    const wanted = o.tasks.filter((t) => todo.some((p) => p.task === t.id));
    await Promise.all(
      wanted.map(async (t) => {
        const dir = join(root, "proof", t.id);
        await rm(dir, { recursive: true, force: true });
        await writeSolution(t, "reference", dir, shared.mizanBase);
        const checks = await grade(t, dir, shared, []);
        if (shareOf(checks) < 1) throw new RefusedError(`the reference solution of ${t.id} fails on this machine: ${checks.filter((c) => !c.pass).map((c) => c.name).join("; ")}`);
        names.set(t.id, checks.map((c) => c.name));
      }),
    );
    await rm(join(root, "proof"), { recursive: true, force: true });
    o.say(`the hidden checks work here (${String(wanted.length)} reference solution(s) pass)`);

    const gradeCache = new Map<string, readonly CheckResult[]>();
    const one = async (p: Planned): Promise<Row> => {
      const task = o.tasks.find((t) => t.id === p.task) as Task;
      const env = o.pretend === null ? null : await stage(o.pretend.world, task, p, join(root, "pretend"), shared.mizanBase, await canaryOf(task));
      return runArm({
        task, arm: p.arm, repeat: p.repeat, shared, limitMs: o.pretend?.limitMs ?? LIMIT_MIN[task.size] * 60_000, keep: join(o.out, "raw", keyOf(p)), checkNames: names.get(task.id) as string[], keepFolder: o.keepFolders === true,
        ...(env === null ? {} : { pretend: { env, program: realKstack ? null : PRETEND_KSTACK, gradeCache } }),
        onStart: (t) => {
          token = t;
          void mark(o.out, { pid: process.pid, token: t, root });
        },
      });
    };
    for (const [i, p] of todo.entries()) {
      o.say(`${new Date().toISOString().slice(0, 16)} run ${String(rows.length + 1)} of ${String(rows.length + todo.length - i)}: ${p.task}, time ${String(p.repeat + 1)}, ${p.arm}`);
      let row: Row;
      try {
        row = await one(p);
      } catch (err) {
        if (!(err instanceof AccountStopped)) throw err;
        o.say(`${err.message}. The run is thrown away and will be done again. When the limit has reset (or you have signed in again), start the same command once more.`);
        return { ...(await save()), ended: "account" };
      }
      token = null;
      rows.push(row);
      done.add(keyOf(p));
      const saved = await save();
      o.say(`  ${row.outcome}: ${(row.score * 100).toFixed(1)}% of the checks, ${(row.wall_ms / 60_000).toFixed(1)} min, $${row.cost_usd.toFixed(2)}${row.note === null ? "" : ` (${row.note})`}`);
      if (o.afterRun !== undefined && !o.afterRun(row)) return { ...saved, ended: "stopped" };
    }
    return { ...(await save()), ended: "complete" };
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await release(o.out);
  }
}
