// Attacks on the clearing of parts that never started (src/osa/unstarted-parts.ts): can a person's own work be deleted or overwritten?
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { clearUnstartedParts } from "../../src/osa/unstarted-parts.ts";
import { tempGitRepo } from "../../src/osa/fixtures.test.ts";
import { createPartWorktree } from "../../src/verify/worktree.ts";
import { upsertPart } from "../../src/dispatch/parts-index.ts";
import { readTurnLedger } from "../../src/dispatch/turn-ledger.ts";
import { git, row } from "./kit.ts";

const g = (dir: string, ...a: string[]): string => git(dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a).trim();
async function setUp() {
  const repoDir = await realpath(await tempGitRepo()), root = await realpath(await mkdtemp(join(tmpdir(), "kstack-unst-"))), runId = randomUUID();
  await writeFile(join(repoDir, ".gitignore"), "node_modules/\n.env\n.osa/\n"); g(repoDir, "add", ".gitignore"); g(repoDir, "commit", "-qm", "ignore");
  const made = await createPartWorktree({ repoDir, root, runId, part: "p1-a", baseSha: g(repoDir, "rev-parse", "HEAD") });
  if (!made.created) throw new Error(made.reason);
  await upsertPart(repoDir, runId, { phase: 1, part: "A", name: "p1-a", phase_run_id: randomUUID(), updated_at: "2026-12-01T10:00:00.000Z", state: "pending" });
  return { repoDir, root, runId, path: made.path, branch: made.branch };
}
type R = Awaited<ReturnType<typeof setUp>>;
/** Where a file with this text can still be found: in the part's folder, in a folder moved aside, in the project, or nowhere. */
async function where(r: R, name: string): Promise<string> {
  const hits: string[] = [];
  for (const d of [r.repoDir, ...(await readdir(r.root)).map((x) => join(r.root, x))]) if (existsSync(join(d, name))) hits.push(d.replace(r.root, "<parts>").replace(r.repoDir, "<project>"));
  return hits.join(", ") || "GONE";
}
const tries: Record<string, (r: R) => Promise<string>> = {
  "an ignored file (.env) in the part's folder": async (r) => { await writeFile(join(r.path, ".env"), "KEY=x"); return ".env"; },
  "an ignored folder (node_modules/mine)": async (r) => { await mkdir(join(r.path, "node_modules")); await writeFile(join(r.path, "node_modules", "mine"), "x"); return "node_modules/mine"; },
  "a new file": async (r) => { await writeFile(join(r.path, "notes.md"), "x"); return "notes.md"; },
  "a changed file, staged": async (r) => { await writeFile(join(r.path, ".gitignore"), "changed"); g(r.path, "add", ".gitignore"); return ".gitignore"; },
  "a commit on another branch made in the part's folder": async (r) => { g(r.path, "switch", "-qc", "my-idea"); await writeFile(join(r.path, "idea.md"), "x"); g(r.path, "add", "."); g(r.path, "commit", "-qm", "my idea"); return "idea.md"; },
  "a commit without a branch (detached) in the part's folder": async (r) => { g(r.path, "switch", "-q", "--detach"); await writeFile(join(r.path, "loose.md"), "x"); g(r.path, "add", "."); g(r.path, "commit", "-qm", "loose"); return "loose.md"; },
  "a link in the part's folder to the project's own folder": async (r) => { await mkdir(join(r.repoDir, "node_modules")); await writeFile(join(r.repoDir, "node_modules", "real"), "x"); await symlink(join(r.repoDir, "node_modules"), join(r.path, "node_modules")); return "node_modules/real"; },
  "a builder that ran and had not committed yet (its ledger has a turn)": async (r) => {
    await writeFile(join(r.path, "half.txt"), "x");
    await mkdir(join(r.path, ".osa", "runs", r.runId), { recursive: true });
    const head = g(r.path, "rev-parse", "HEAD"), path = join(r.path, ".osa", "runs", r.runId, "build-turns.json");
    await writeFile(path, JSON.stringify({ schema_version: 1, osa_run_id: r.runId, entries: [{ phase: 1, phase_run_id: randomUUID(), part: "p1-a", turn_index: 0, slot_index: 0, archetype: "executor", provider: "codex-cli", session: { support: "none", id: null, mode: "none" }, state: "started", head_before: head, commits: [], handoff_path: "x.json", failure_kind: null, started_at: "2026-12-01T10:00:00Z", ended_at: null }] }));
    if ((await readTurnLedger(r.path, r.runId))?.entries.length !== 1) throw new Error("the ledger is not a valid one");
    return "half.txt";
  },
  "the person's uncommitted work in the project": async (r) => { await writeFile(join(r.repoDir, "wip.txt"), "x"); await writeFile(join(r.repoDir, ".gitignore"), "wip"); return "wip.txt"; },
};
await Promise.all(Object.entries(tries).map(async ([name, f]) => {
  const r = await setUp(), file = await f(r);
  const commits = g(r.repoDir, "log", "--all", "--format=%s").split("\n").length;
  const cleared = await clearUnstartedParts(r.repoDir, r.runId);
  const branches = g(r.repoDir, "branch", "--format=%(refname:short)").split("\n").join(",");
  row(name, `cleared=${cleared.length} file: ${await where(r, file)}; branches: ${branches.replace(/osa\/\S+?(?=,|$)/g, "osa/..")}; commits before ${commits}, now ${g(r.repoDir, "log", "--all", "--format=%s").split("\n").length}`);
}));
