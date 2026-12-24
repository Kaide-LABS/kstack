// The folder one run works in: a fresh copy every time, outside this repository, holding the starting files and nothing about the test.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PinnedRepo, RequestDef } from "./types.ts";

const GIT_ENV = { GIT_AUTHOR_NAME: "bench", GIT_AUTHOR_EMAIL: "bench@example.invalid", GIT_COMMITTER_NAME: "bench", GIT_COMMITTER_EMAIL: "bench@example.invalid" };

export function run(command: string, args: readonly string[], cwd: string, timeoutMs = 600_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, [...args], { cwd, env: { ...process.env, ...GIT_ENV }, timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err === null) resolve(stdout);
      else reject(new Error(`${command} ${args.slice(0, 2).join(" ")} failed: ${(stderr.trim() || err.message).slice(0, 500)}`));
    });
  });
}

/** Fetches a pinned repository once into `cacheDir` and returns the folder with the files of that commit, without its history. */
export async function pinnedFiles(name: string, repo: PinnedRepo, cacheDir: string, from: string = repo.url): Promise<string> {
  const files = join(cacheDir, `${name}-${repo.commit.slice(0, 12)}`);
  if (existsSync(join(files, ".complete"))) return join(files, "tree");
  const clone = mkdtempSync(join(tmpdir(), "unstated-clone-"));
  await run("git", ["clone", "--quiet", "--no-checkout", from, clone], tmpdir());
  await run("git", ["cat-file", "-e", `${repo.commit}^{commit}`], clone);
  mkdirSync(join(files, "tree"), { recursive: true });
  const tar = join(clone, "tree.tar");
  await run("git", ["archive", "--format=tar", "-o", tar, repo.commit], clone);
  await run("tar", ["-xf", tar, "-C", join(files, "tree")], clone);
  writeFileSync(join(files, ".complete"), `${repo.url} ${repo.commit}\n`);
  return join(files, "tree");
}

/** A new folder with the starting files committed. `plan` is a folder with the agreed plan's files to lay over it (they stay uncommitted, as the product leaves them). */
export async function freshWorkspace(request: RequestDef, tree: string | null, plan: string | null): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "project-"));
  if (tree !== null) cpSync(tree, dir, { recursive: true });
  else {
    writeFileSync(join(dir, "README.md"), "# New project\n");
    writeFileSync(join(dir, ".gitignore"), "node_modules/\n.osa/\n");
  }
  await run("git", ["init", "-q", "-b", "main"], dir);
  await run("git", ["add", "-A"], dir);
  await run("git", ["commit", "-q", "-m", request.start === "empty" ? "start" : "import"], dir);
  if (plan !== null) cpSync(plan, dir, { recursive: true });
  return dir;
}
