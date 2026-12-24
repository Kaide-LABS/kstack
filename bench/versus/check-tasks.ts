// Proves the hidden checks: every reference solution passes them all, and every wrong solution fails exactly the checks it should.
//   node bench/versus/check-tasks.ts [--mizan DIR] [--tasks a,b] [--show]     (--show prints what each solution fails)
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { proveTask } from "./lib/prove.ts";
import { SHARED_PYTHON_DIR, sharedPython } from "./lib/python.ts";
import { VERSUS_DIR, exportMizan, loadTasks } from "./lib/tasks.ts";

const { values: v } = parseArgs({ options: { mizan: { type: "string", default: join(VERSUS_DIR, "..", "..", "..", "mizan") }, tasks: { type: "string" }, show: { type: "boolean", default: false } } });
const wanted = v.tasks?.split(",");
const tasks = (await loadTasks()).filter((t) => wanted === undefined || wanted.includes(t.id));
const dir = await mkdtemp(join(tmpdir(), "prove-"));
try {
  const needsMizan = tasks.some((t) => t.base === "mizan");
  const mizanBase = needsMizan ? join(dir, "mizan") : null;
  if (mizanBase !== null) await exportMizan(v.mizan, mizanBase);
  const python = needsMizan ? await sharedPython(SHARED_PYTHON_DIR) : null;
  const all = (await Promise.all(tasks.map((t) => proveTask(t, { python, mizanBase }, dir)))).flat();
  for (const r of all) {
    process.stdout.write(`${r.ok ? "ok  " : "BAD "} ${r.task} / ${r.solution}: ${String(r.passed)} of ${String(r.total)} checks pass${r.problem === null ? "" : ` -- ${r.problem}`}\n`);
    if (v.show) for (const f of r.failed) process.stdout.write(`       fails ${f}\n`);
  }
  process.exitCode = all.every((r) => r.ok) ? 0 : 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
