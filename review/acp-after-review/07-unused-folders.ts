// A builder's folder that was never used: more ways to lose something in it than the third review tried. Usage: node 07-unused-folders.ts
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, realpath, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { clearUnstartedParts } from "../../src/osa/unstarted-parts.ts";
import { tempGitRepo } from "../../src/osa/fixtures.test.ts";
import { createPartWorktree } from "../../src/verify/worktree.ts";
import { upsertPart } from "../../src/dispatch/parts-index.ts";
const g = (d: string, ...a: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: d, encoding: "utf8" }).trim();
interface R { repoDir: string; root: string; runId: string; path: string; branch: string }
const T = "my-very-own-text";
const commit = async (d: string, f: string): Promise<void> => { await writeFile(join(d, f), T); g(d, "add", "."); g(d, "commit", "-qm", "mine"); };
const tries: Record<string, (r: R) => Promise<void>> = {
  "nothing of anybody's": () => Promise.resolve(),
  "an ignored file": (r) => writeFile(join(r.path, ".env"), T),
  "an untracked file": (r) => writeFile(join(r.path, "x.md"), T),
  "a changed file git was told to skip (skip-worktree)": async (r) => { g(r.path, "update-index", "--skip-worktree", "base.txt"); await writeFile(join(r.path, "base.txt"), T); },
  "a changed file git was told not to look at (assume-unchanged)": async (r) => { g(r.path, "update-index", "--assume-unchanged", "base.txt"); await writeFile(join(r.path, "base.txt"), T); },
  "untracked files hidden by the config (status.showUntrackedFiles=no)": async (r) => { g(r.repoDir, "config", "status.showUntrackedFiles", "no"); await writeFile(join(r.path, "x.md"), T); },
  "a git project of its own inside": async (r) => { const d = join(r.path, "inner"); await mkdir(d); g(d, "init", "-q"); await commit(d, "x.md"); },
  "a loose commit, then back on the branch": async (r) => { g(r.path, "switch", "-q", "--detach"); await commit(r.path, "x.md"); g(r.path, "switch", "-q", r.branch); },
  "a loose commit, git keeps no history of HEAD (core.logAllRefUpdates=false)": async (r) => { g(r.repoDir, "config", "core.logAllRefUpdates", "false"); g(r.path, "switch", "-q", "--detach"); await commit(r.path, "x.md"); },
  "the same, set before the folder was made": async (r) => { g(r.path, "switch", "-q", "--detach"); await commit(r.path, "x.md"); },
  "a commit on the builder's branch, taken off again (reset)": async (r) => { await commit(r.path, "x.md"); g(r.path, "reset", "-q", "--hard", "HEAD~1"); },
  "a stash": async (r) => { await writeFile(join(r.path, "base.txt"), T); g(r.path, "stash", "-q"); },
  "a stopped rebase with a resolved file": async (r) => { g(r.path, "switch", "-qc", "one"); await writeFile(join(r.path, "base.txt"), "one"); g(r.path, "commit", "-qam", "one"); g(r.path, "switch", "-qC", "two", "HEAD~1"); await writeFile(join(r.path, "base.txt"), "two"); g(r.path, "commit", "-qam", "two"); spawnSync("git", ["rebase", "one"], { cwd: r.path }); await writeFile(join(r.path, "base.txt"), T); },
};
await Promise.all(Object.entries(tries).map(async ([name, f]) => {
  const repoDir = await realpath(await tempGitRepo()), root = await realpath(await mkdtemp(join(tmpdir(), "kstack-unused-"))), runId = randomUUID();
  if (name.startsWith("the same, set")) g(repoDir, "config", "core.logAllRefUpdates", "false");
  await writeFile(join(repoDir, ".gitignore"), ".env\n.osa/\n"); await writeFile(join(repoDir, "base.txt"), "base"); g(repoDir, "add", "."); g(repoDir, "commit", "-qm", "base");
  const made = await createPartWorktree({ repoDir, root, runId, part: "p1-a", baseSha: g(repoDir, "rev-parse", "HEAD") }); if (!made.created) throw new Error(made.reason);
  await upsertPart(repoDir, runId, { phase: 1, part: "A", name: "p1-a", phase_run_id: randomUUID(), updated_at: "2026-12-01T10:00:00.000Z", state: "pending" });
  await f({ repoDir, root, runId, path: made.path, branch: made.branch });
  const cleared = await clearUnstartedParts(repoDir, runId);
  const disk = spawnSync("grep", ["-rlF", "--exclude-dir=.git", T, root], { encoding: "utf8" }).stdout.trim() !== "";
  const refs = g(repoDir, "for-each-ref", "--format=%(refname)").split("\n").filter((x) => spawnSync("git", ["grep", "-qF", T, x], { cwd: repoDir }).status === 0);
  const folders = (await readdir(root, { recursive: true })).filter((x) => /p1-a[^/]*$/.test(x));
  console.log(`${name.padEnd(76)} cleared=${cleared.length} the text: ${[disk ? "on disk" : "", ...refs].filter((x) => x !== "").join(", ") || (name.startsWith("nothing") ? "-" : "GONE")}; folders: ${folders.map((x) => x.replace(/^.*\//, "").replace(/unused-.*/, "unused-..")).join() || "none"}`);
}));
void existsSync;
