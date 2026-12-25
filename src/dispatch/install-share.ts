// One install for the parts of a phase (`build.parallel.sharedInstall`): the first part to reach the install step runs `build.parallel.installCommand`;
// when that leaves exactly one new ignored folder, `node_modules`, the folder is copied once to a side folder and every other part copies it into its own
// worktree instead of running the command again. Anything this file cannot prove falls back to running the command in that worktree, as before.
//
// Why only `node_modules` of an npm, pnpm, yarn or bun install: it is the one install result that lives inside the worktree, is not tracked, and is made
// of relative links and plain files, so a copy in a sibling folder is the same install. A virtualenv, a build folder or anything else an install can leave
// holds absolute paths or machine state and is never copied. Every part starts from the same base commit (checked), so the lockfile is the same.
//
// A copy is made inside the worktree's `.osa/` folder and renamed into place only when complete, so a part killed during it never has a half folder where
// `node_modules` belongs; its marker is written last, so a resume runs the command again for it. The side folder is removed when the parts run ends.

import { cp, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm } from "node:fs/promises";
import { posix, win32, join } from "node:path";
import { constants } from "node:fs";
import type { EventSink } from "../osa/events.ts";
import { runProcess } from "../util/exec.ts";
import { sha256String } from "../util/hash.ts";
import { osaDir } from "../util/paths.ts";
import { projectNames } from "../verify/git.ts";
import { writeInstallMarker, type InstallStepResult } from "./install-command.ts";

const GIT_TIMEOUT_MS = 60_000;
/** The folder under the run's worktree root that holds the one warm copy. Never a worktree. */
export const WARM_DIR_NAME = ".osa-warm-install";
const NODE_INSTALLERS: ReadonlySet<string> = new Set(["npm"]);
/** The largest file read for a worktree path; a larger one cannot be proved free of it, so the install is not shared. */
const MAX_SCANNED_FILE_BYTES = 64 * 1024 * 1024;
const NODE_MODULES = "node_modules";

/** True when `argv` is an npm command, the one package manager whose `node_modules` this file knows is a plain tree a copy can stand in for. pnpm, yarn and bun run the command in every part. Pure. */
export function isNodeInstaller(argv: readonly string[]): boolean {
  const program = (argv[0] ?? "").split(/[\\/]/).pop()?.toLowerCase().replace(/\.(cmd|exe|bat)$/, "") ?? "";
  return NODE_INSTALLERS.has(program);
}

export type InstallHow = "ran" | "copied" | "fallback";

export interface InstallShareRun {
  readonly result: InstallStepResult;
  readonly how: InstallHow;
  /** Why a part that could have copied ran the command instead; null otherwise. */
  readonly reason: string | null;
  /** Milliseconds spent on the copy (`copied`) or on publishing the warm copy (the part that ran the command); null when none was made. */
  readonly copyMs: number | null;
}

export interface InstallShare {
  /** Runs the install for one part: `install` runs the real command, and is called by the part that goes first and by any part that cannot copy. */
  run(args: { readonly partName: string; readonly worktreeDir: string; readonly install: () => Promise<InstallStepResult> }): Promise<InstallShareRun>;
  /** Removes the side folder. Safe to call twice. */
  dispose(): Promise<void>;
}

export interface InstallShareInput {
  readonly installCommand: readonly string[];
  /** The run's worktree root: the side folder is made under it. */
  readonly root: string;
  /** The commit every part's worktree starts from. */
  readonly baseSha: string;
  /** Tests only: replaces the folder copy. */
  readonly copyDir?: (from: string, to: string) => Promise<void>;
}

interface Warm {
  readonly dir: string;
  readonly entries: number;
  readonly lockSha: string | null;
  readonly from: string;
}
type Published = { readonly warm: Warm } | { readonly reason: string };

async function git(cwd: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly stdout: string }> {
  try {
    const out = await runProcess({ command: "git", args, cwd, timeoutMs: GIT_TIMEOUT_MS });
    return { ok: out.exitCode === 0, stdout: out.stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

/** The entries of `git` output separated by NUL, without OSA's own folder. */
function pathsOf(stdout: string): string[] {
  return stdout.split("\0").filter((p) => p !== "" && p !== ".osa/" && p !== ".osa" && !p.startsWith(".osa/"));
}

/**
 * Why `dir` is not a plain worktree whose only change is an ignored `node_modules` (or, with `requireNodeModules` false, no change at all), or null when it is.
 * Reads only. `status --porcelain` lists changed tracked files and untracked files that are not ignored; the second call lists the ignored top-level paths.
 */
async function treeProblem(dir: string, baseSha: string, requireNodeModules: boolean): Promise<string | null> {
  const head = await git(dir, ["rev-parse", "HEAD"]);
  if (!head.ok || head.stdout.trim() !== baseSha) return "the worktree is not at the phase's base commit";
  const status = await git(dir, ["status", "--porcelain", "-z", "--untracked-files=all"]);
  if (!status.ok) return "git status failed in the worktree";
  const nameOf = await projectNames(dir);
  const changed = status.stdout.split("\0").filter((entry) => entry !== "").map((entry) => entry.slice(0, 3) + nameOf(entry.slice(3))).filter((entry) => !/^.. \.osa(\/|$)/.test(entry) && !/^\?\? \.osa(\/|$)/.test(entry));
  if (changed.length > 0) return `the worktree has changed or untracked files (${changed.slice(0, 3).map((e) => e.slice(3)).join(", ")})`;
  const ignored = await git(dir, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]);
  if (!ignored.ok) return "git could not list the ignored paths of the worktree";
  const paths = pathsOf(ignored.stdout);
  const expected = requireNodeModules ? [`${NODE_MODULES}/`] : [];
  if (paths.length !== expected.length || paths.some((p, i) => p !== expected[i])) {
    return requireNodeModules ? `the install left ${paths.length === 0 ? "no ignored folder" : `ignored paths other than ${NODE_MODULES}/ (${paths.slice(0, 3).join(", ")})`}` : `the worktree already has ignored paths (${paths.slice(0, 3).join(", ")})`;
  }
  return null;
}

async function isRealDir(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isDirectory() && !info.isSymbolicLink();
  } catch {
    return false;
  }
}

/** The same figures for the source and a copy: the number of top-level entries of `node_modules`, and the hash of npm's hidden lockfile when it has one. */
async function fingerprint(modulesDir: string): Promise<{ readonly entries: number; readonly lockSha: string | null }> {
  const entries = (await readdir(modulesDir)).length;
  let lockSha: string | null = null;
  try {
    lockSha = sha256String(await readFile(join(modulesDir, ".package-lock.json"), "utf8"));
  } catch {
    lockSha = null;
  }
  return { entries, lockSha };
}

/**
 * Why `dir` (an installed `node_modules`) holds something tied to the worktree it was installed in, or null when it holds nothing of the kind: a symbolic
 * link with an absolute target, or a file that contains the worktree's own path. Such a copy would point at, or name, another part's folder. A file too large
 * to read is not proved free of the path. Reads only.
 */
export async function bindingToWorktree(dir: string, worktreeDir: string): Promise<string | null> {
  const needles = new Set<string>([worktreeDir]);
  try {
    needles.add(await realpath(worktreeDir));
  } catch {
    // the plain path is still checked
  }
  const buffers = [...needles].map((n) => Buffer.from(n, "utf8"));
  const walk = async (current: string): Promise<string | null> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        const target = await readlink(path);
        if (posix.isAbsolute(target) || win32.isAbsolute(target)) return `${path} is a link with an absolute target (${target})`;
      } else if (entry.isDirectory()) {
        const inner = await walk(path);
        if (inner !== null) return inner;
      } else if (entry.isFile()) {
        const info = await lstat(path);
        if (info.size > MAX_SCANNED_FILE_BYTES) return `${path} is too large to check for the worktree's path`;
        const content = await readFile(path);
        if (buffers.some((b) => content.includes(b))) return `${path} contains the worktree's path`;
      }
    }
    return null;
  };
  return walk(dir);
}

async function defaultCopyDir(from: string, to: string): Promise<void> {
  // Copy-on-write where the file system has it, a plain copy where it does not; links are kept as they are (relative links stay relative).
  await cp(from, to, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE });
}

/**
 * The install share of one parts run, or null when the command is not a Node package manager's (nothing is shared then: every part runs it, as before).
 * Never throws for a refusal: a part that cannot copy gets `how: "fallback"` with the reason.
 */
export function createInstallShare(input: InstallShareInput): InstallShare | null {
  if (!isNodeInstaller(input.installCommand)) return null;
  const copyDir = input.copyDir ?? defaultCopyDir;
  const warmRoot = join(input.root, WARM_DIR_NAME);
  let leader: Promise<Published> | null = null;

  const publish = async (partName: string, worktreeDir: string): Promise<Published> => {
    try {
      const problem = await treeProblem(worktreeDir, input.baseSha, true);
      if (problem !== null) return { reason: problem };
      const source = join(worktreeDir, NODE_MODULES);
      if (!(await isRealDir(source))) return { reason: `${NODE_MODULES} is not a folder in the worktree` };
      const bound = await bindingToWorktree(source, worktreeDir);
      if (bound !== null) return { reason: `the installed ${NODE_MODULES} is tied to its own worktree: ${bound}` };
      await rm(warmRoot, { recursive: true, force: true });
      await mkdir(warmRoot, { recursive: true });
      const target = join(warmRoot, NODE_MODULES);
      await copyDir(source, target);
      const a = await fingerprint(source);
      const b = await fingerprint(target);
      if (a.entries !== b.entries || a.lockSha !== b.lockSha) return { reason: "the warm copy does not match the installed folder" };
      return { warm: { dir: target, entries: a.entries, lockSha: a.lockSha, from: partName } };
    } catch (err) {
      return { reason: `the warm copy could not be made (${err instanceof Error ? err.message : String(err)})` };
    }
  };

  const copyInto = async (partName: string, worktreeDir: string, warm: Warm): Promise<string | null> => {
    try {
      const problem = await treeProblem(worktreeDir, input.baseSha, false);
      if (problem !== null) return problem;
      const final = join(worktreeDir, NODE_MODULES);
      try {
        await lstat(final);
        return `${NODE_MODULES} already exists in the worktree`;
      } catch {
        // absent, as expected
      }
      const staging = join(osaDir(worktreeDir), "install-copy");
      await rm(staging, { recursive: true, force: true });
      await mkdir(staging, { recursive: true });
      const partial = join(staging, NODE_MODULES);
      await copyDir(warm.dir, partial);
      const got = await fingerprint(partial);
      if (got.entries !== warm.entries || got.lockSha !== warm.lockSha) {
        await rm(staging, { recursive: true, force: true });
        return "the copy does not match the warm folder";
      }
      await rename(partial, final);
      await rm(staging, { recursive: true, force: true });
      return null;
    } catch (err) {
      // A failed copy may leave a partial folder in the staging area only; the real one is untouched until the rename.
      return `the copy failed (${err instanceof Error ? err.message : String(err)})`;
    }
  };

  return {
    async run({ partName, worktreeDir, install }): Promise<InstallShareRun> {
      if (leader === null) {
        let settle: (p: Published) => void = () => undefined;
        leader = new Promise<Published>((resolve) => {
          settle = resolve;
        });
        try {
          const result = await install();
          if (!result.ok || !result.ran) {
            settle({ reason: result.ok ? "the install did not run in the first part" : "the first part's install did not succeed" });
            return { result, how: "ran", reason: null, copyMs: null };
          }
          const started = Date.now();
          const published = await publish(partName, worktreeDir);
          settle(published);
          return { result, how: "ran", reason: "reason" in published ? published.reason : null, copyMs: Date.now() - started };
        } catch (err) {
          settle({ reason: "the first part's install stopped with an error" });
          throw err;
        }
      }
      const published = await leader;
      if ("reason" in published) {
        return { result: await install(), how: "fallback", reason: published.reason, copyMs: null };
      }
      const started = Date.now();
      const problem = await copyInto(partName, worktreeDir, published.warm);
      if (problem !== null) return { result: await install(), how: "fallback", reason: problem, copyMs: null };
      const copyMs = Date.now() - started;
      try {
        await writeInstallMarker(worktreeDir, input.installCommand, copyMs, published.warm.from);
      } catch {
        // Without a marker a resume runs the command again for this worktree, which is the safe direction.
      }
      return {
        result: { ran: false, ok: true, alreadyInstalled: false, command: input.installCommand.join(" "), exitCode: null, durationMs: copyMs, outputTail: "", reason: null },
        how: "copied",
        reason: null,
        copyMs,
      };
    },
    async dispose(): Promise<void> {
      await rm(warmRoot, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}
