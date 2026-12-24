// Prepares what all arms share, once per start, and a fresh folder for every run.
//
// Nothing an agent can see points at this repository: the work happens in a temporary folder, KStack runs from a copy without its bench/ folder, and
// the environment an arm gets holds no path into the checkout. The hidden checks are therefore not in the folder, not beside it, and not named.
import { access, chmod, cp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { delimiter, join } from "node:path";
import { writeParallelGate } from "../../../src/osa/parallel-gate.ts";
import { packageRoot, readBuildStamp } from "../../../src/verify/build-stamp.ts";
import { MODEL, isKstack, kstackSettings } from "./arms.ts";
import type { GradeTools } from "./grade.ts";
import { SHARED_PYTHON_DIR, privatePython, sharedPython } from "./python.ts";
import { VERSUS_DIR, exec, exportMizan, gitInit, writeStart } from "./tasks.ts";
import type { Arm, Task } from "./types.ts";

export interface Shared extends GradeTools {
  /** Holds everything below; short and neutral, outside the repository. */
  readonly root: string;
  /** Folder with the recording `claude`, first on every arm's PATH. */
  readonly bin: string;
  /** The program the wrapper starts. */
  readonly claude: string;
  /** The copy of KStack the arms run, or the pretend one. */
  readonly kstackHome: string;
  readonly kstackBuild: string;
}

const exists = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** KStack as an installed package would be: its build, its packages and nothing else. */
async function copyKstack(dest: string): Promise<string> {
  const root = packageRoot();
  const stamp = readBuildStamp(root);
  if (stamp === null || !(await exists(join(root, "dist", "cli", "main.js")))) throw new Error("KStack is not built: run `npm ci && npm run build` first");
  await mkdir(dest, { recursive: true });
  for (const part of ["dist", "node_modules", "package.json"]) await cp(join(root, part), join(dest, part), { recursive: true, verbatimSymlinks: true });
  return stamp.source_hash;
}

export async function prepareShared(o: { readonly root: string; readonly claude: string; readonly mizanDir: string | null; readonly kstack: boolean }): Promise<Shared> {
  await mkdir(o.root, { recursive: true });
  const bin = join(o.root, "bin");
  await mkdir(bin, { recursive: true });
  await cp(join(VERSUS_DIR, "lib", "claude-wrapper.mjs"), join(bin, "claude.mjs"));
  await chmod(join(bin, "claude.mjs"), 0o755);
  await rm(join(bin, "claude"), { force: true });
  await symlink("claude.mjs", join(bin, "claude"));
  const kstackHome = join(o.root, "app");
  const kstackBuild = o.kstack ? await copyKstack(kstackHome) : "pretend";
  let mizanBase: string | null = null;
  let python: string | null = null;
  if (o.mizanDir !== null) {
    mizanBase = join(o.root, "base");
    await rm(mizanBase, { recursive: true, force: true });
    await exportMizan(o.mizanDir, mizanBase);
    python = await sharedPython(SHARED_PYTHON_DIR);
  }
  return { root: o.root, bin, claude: o.claude, kstackHome, kstackBuild, mizanBase, python };
}

export interface RunPlace {
  readonly token: string;
  readonly dir: string;
  readonly repo: string;
  readonly log: string;
  readonly env: NodeJS.ProcessEnv;
}

/** Names that would tell an agent about the test, or give one arm the settings of the session this test was started from. */
const DROPPED = /^(?:NODE_TEST_CONTEXT|NODE_OPTIONS|OLDPWD|INIT_CWD|VIRTUAL_ENV|PYTHONPATH|CLAUDECODE|CLAUDE_CODE_(?!OAUTH_TOKEN|USE_)\w+|ANTHROPIC_MODEL|ANTHROPIC_DEFAULT_\w+|OSA_\w+|HARNESSIFY_\w+|CLW_\w+|npm_\w+)$/;

/** A fresh copy of the task's starting files in its own folder, with its own temporary folder, KStack memory and Python environment. */
export async function newRun(task: Task, arm: Arm, shared: Shared, extraEnv: Readonly<Record<string, string>> = {}): Promise<RunPlace> {
  const token = randomBytes(6).toString("hex");
  const dir = join(shared.root, token);
  const place = { token, dir, repo: join(dir, task.base === "mizan" ? "mizan" : task.id), log: join(dir, "log") };
  await mkdir(join(dir, "tmp"), { recursive: true });
  await mkdir(place.log);
  await writeStart(task, place.repo, shared.mizanBase);
  await gitInit(place.repo);

  const env: NodeJS.ProcessEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROPPED.test(k)));
  const path = [shared.bin];
  if (task.base === "mizan") path.push(await privatePython(join(dir, "py"), shared.python as string, place.repo));
  Object.assign(env, {
    PATH: [...path, env["PATH"] ?? ""].join(delimiter),
    PWD: place.repo,
    TMPDIR: join(dir, "tmp"),
    // The same author for every arm; KStack commits its own work and must not fail on a machine without a git identity.
    GIT_AUTHOR_NAME: "owner", GIT_AUTHOR_EMAIL: "owner@example.invalid", GIT_COMMITTER_NAME: "owner", GIT_COMMITTER_EMAIL: "owner@example.invalid",
    DISABLE_AUTOUPDATER: "1",
    CLW_REAL: shared.claude, CLW_LOG: place.log, CLW_MODEL: MODEL,
    ...extraEnv,
  });
  if (isKstack(arm)) {
    const settings = join(dir, "settings.json");
    await writeFile(settings, JSON.stringify(kstackSettings(arm), null, 2));
    // KStack's memory is on by default and shared between projects: without a store of its own, a repeat would learn from the run before it.
    Object.assign(env, { OSA_USER_CONFIG: settings, OSA_MEMORY_DB: join(dir, "memory.db") });
    if (arm === "kstack-swarm") {
      // The swarm refuses to start without a record of three passed runs of this exact build. bench/lib/real.ts writes a stand-in for the same reason.
      const gate = join(dir, "gate.json");
      if (shared.kstackBuild !== "pretend") await writeParallelGate(gate, { schema_version: 1, passed_at: new Date().toISOString(), osa_build_hash: shared.kstackBuild, runs_passed: 3, runs_total: 3, resume_checked: true });
      env["OSA_PARALLEL_GATE"] = gate;
    }
  }
  return { ...place, env };
}

/** KStack's own papers (plans, specs, run records). They are counted apart from the lines of the program. */
const PAPERWORK = /^(?:runs\/|\.osa\/|\.claude\/|docs\/previous-builds\/|PHASE_\d+_SPEC\.md$|BUILD_COMPLETE\.md$|COMPREHENSION\.md$|(?:osa|harnessify)\.config\.json$)/;
const NOT_WRITTEN = /(?:^|\/)(?:node_modules|__pycache__|\.venv|\.mypy_cache|\.ruff_cache|\.pytest_cache)\/|(?:^|\/)package-lock\.json$/;

export interface Changes {
  readonly added: number;
  readonly removed: number;
  readonly files: number;
  readonly paperwork_added: number;
}

/** What changed since the starting commit, committed or not, and the whole change as a patch file. Uses its own index, so the folder stays as it was. */
export async function changesSinceStart(repo: string, patchFile: string): Promise<Changes> {
  const env = { ...process.env, GIT_INDEX_FILE: `${patchFile}.index` };
  const git = async (...args: string[]): Promise<string> => (await exec("git", args, { cwd: repo, env, maxBuffer: 256 * 1024 * 1024 })).stdout;
  try {
    const start = (await git("rev-list", "--max-parents=0", "HEAD")).trim().split("\n").at(-1) as string;
    await git("add", "-A");
    await git("diff", "--cached", "--binary", `--output=${patchFile}`, start);
    const sum = { added: 0, removed: 0, files: 0, paperwork_added: 0 };
    for (const line of (await git("diff", "--cached", "--numstat", "--no-renames", start)).split("\n")) {
      const [a, r, path] = line.split("\t");
      if (path === undefined || NOT_WRITTEN.test(path)) continue;
      const added = Number(a) || 0;
      if (PAPERWORK.test(path)) sum.paperwork_added += added;
      else {
        sum.added += added;
        sum.removed += Number(r) || 0;
        sum.files += 1;
      }
    }
    return sum;
  } finally {
    await rm(`${patchFile}.index`, { force: true });
  }
}

export const readText = (p: string): Promise<string> => readFile(p, "utf8").catch(() => "");
