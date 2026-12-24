// The hidden checks are proved: each reference solution passes all of them, and each wrong solution fails exactly the ones it should.
// The mizan tasks need a checkout of mizan (beside this repository, or named by VERSUS_MIZAN) with the pinned commit, and the Python packages, which
// `node bench/versus/check-tasks.ts` installs. Without them those three are skipped here.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proveTask } from "./prove.ts";
import { SHARED_PYTHON_DIR } from "./python.ts";
import { VERSUS_DIR, exportMizan, loadTasks } from "./tasks.ts";

const mizanDir = process.env["VERSUS_MIZAN"] ?? join(VERSUS_DIR, "..", "..", "..", "mizan");
const python = join(SHARED_PYTHON_DIR, "bin", "python");
const ready = existsSync(join(mizanDir, ".git")) && existsSync(join(SHARED_PYTHON_DIR, "complete"));
const tasks = await loadTasks();
let dir = "";

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "vs-prove-"));
  if (ready) await exportMizan(mizanDir, join(dir, "mizan"));
});
after(() => rm(dir, { recursive: true, force: true }));

for (const t of tasks) {
  test(`${t.id}: the checks tell right from wrong`, t.base === "mizan" && !ready ? { skip: "needs mizan and its Python packages (see the top of this file)" } : {}, async () => {
    const proofs = await proveTask(t, t.base === "mizan" ? { python, mizanBase: join(dir, "mizan") } : { python: null, mizanBase: null }, dir);
    assert.ok(proofs.length >= 3);
    assert.deepEqual(proofs.filter((p) => !p.ok).map((p) => `${p.solution}: ${p.problem ?? ""}`), []);
  });
}
