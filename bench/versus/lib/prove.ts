import { join } from "node:path";
import { grade } from "./grade.ts";
import type { GradeTools } from "./grade.ts";
import { writeSolution } from "./tasks.ts";
import type { Task } from "./types.ts";

export interface Proof {
  readonly task: string;
  readonly solution: string;
  readonly ok: boolean;
  readonly passed: number;
  readonly total: number;
  readonly failed: readonly string[];
  readonly problem: string | null;
}

/** Grades the reference and every wrong solution of a task and compares what fails with what should fail. */
export async function proveTask(task: Task, tools: GradeTools, scratch: string): Promise<Proof[]> {
  const run = async (solution: string, names: readonly string[]): Promise<{ failed: string[]; names: string[] }> => {
    const dir = join(scratch, `${task.id}-${solution}`);
    await writeSolution(task, solution, dir, tools.mizanBase);
    const checks = await grade(task, dir, tools, names);
    return { failed: checks.filter((c) => !c.pass).map((c) => c.name), names: checks.map((c) => c.name) };
  };
  const ref = await run("reference", []);
  const total = ref.names.length;
  const proof = (solution: string, failed: string[], want: readonly string[]): Proof => {
    const missing = want.filter((n) => !failed.includes(n));
    const extra = failed.filter((n) => !want.includes(n));
    const problem = missing.length + extra.length === 0 ? null : [missing.length > 0 ? `should fail but passes: ${missing.join("; ")}` : "", extra.length > 0 ? `fails but should pass: ${extra.join("; ")}` : ""].filter((s) => s !== "").join(" | ");
    return { task: task.id, solution, ok: problem === null, passed: total - failed.length, total, failed, problem };
  };
  const wrong = await Promise.all(task.wrong.map(async (w) => proof(w.name, (await run(w.name, ref.names)).failed, w.must_fail === "all" ? ref.names : w.must_fail)));
  return [proof("reference", ref.failed, []), ...wrong];
}
