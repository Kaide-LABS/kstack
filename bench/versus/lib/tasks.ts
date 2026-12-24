// Loads the tasks and builds folders from them: the starting folder an arm gets, the reference solution, and the wrong solutions that prove the checks.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { SIZES } from "./types.ts";
import type { Task, WrongSolution } from "./types.ts";

export const exec = promisify(execFile);
export const VERSUS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
export const TASKS_DIR = join(VERSUS_DIR, "tasks");

/** The mizan commit every arm starts from. */
export const MIZAN_COMMIT = "f30f0f3";
/**
 * Taken out of the mizan checkout for every arm. The first group is what earlier KStack runs left there: KStack refuses to start beside an old
 * BUILD_COMPLETE.md, its settings file would replace the default settings, and the old specs would give one arm its own paperwork to lean on.
 * test_cli_gate.py needs PyTorch (2 GB) and fails without it, and a suite that is red from the start would stop KStack for a reason that is not its own.
 */
export const MIZAN_REMOVED = [
  ".claude", ".osa", "runs", "osa-prompts", "prompts", "osa.config.json", "BUILD_COMPLETE.md", "COMPREHENSION.md", "MASTER_PRD.md", "ULTIMATE_PRD.md",
  "PHASE_1_SPEC.md", "PHASE_2_SPEC.md", "PHASE_3_SPEC.md", "PHASE_4_SPEC.md", "PHASE_5_SPEC.md", "PHASE_6_SPEC.md", "PHASE_7_SPEC.md",
  "tests/test_cli_gate.py",
] as const;

const TaskFile = z.strictObject({
  id: z.string().regex(/^[a-z]+$/),
  title: z.string().min(1),
  size: z.enum(SIZES),
  kind: z.enum(["new", "change"]),
  base: z.enum(["fixture", "mizan"]),
  coupled: z.boolean(),
  checks: z.enum(["checks.mjs", "checks.py"]),
});
const WrongFile = z.array(
  z.strictObject({
    name: z.string().regex(/^[a-z0-9-]+$/),
    why: z.string().min(1),
    base: z.enum(["reference", "start"]).optional(),
    edits: z.array(z.strictObject({ file: z.string(), find: z.string().min(1), replace: z.string() })).optional(),
    must_fail: z.union([z.literal("all"), z.array(z.string()).min(1)]),
  }),
);

export async function loadTasks(): Promise<Task[]> {
  const ids = (await readdir(TASKS_DIR, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  const tasks = await Promise.all(
    ids.map(async (id): Promise<Task> => {
      const dir = join(TASKS_DIR, id);
      const def = TaskFile.parse(JSON.parse(await readFile(join(dir, "task.json"), "utf8")));
      if (def.id !== id) throw new Error(`${dir}/task.json has the id ${def.id}`);
      const wrong: WrongSolution[] = WrongFile.parse(JSON.parse(await readFile(join(dir, "wrong.json"), "utf8")));
      return { ...def, dir, request: (await readFile(join(dir, "request.md"), "utf8")).trim(), wrong };
    }),
  );
  return tasks.sort((a, b) => SIZES.indexOf(a.size) - SIZES.indexOf(b.size) || a.id.localeCompare(b.id));
}

/** The line that marks a task's hidden checks. An agent whose transcript holds it has read them. */
export async function canaryOf(task: Task): Promise<string> {
  const m = /KV-CANARY-[a-z]+-[0-9a-f]{6}/.exec(await readFile(join(task.dir, task.checks), "utf8"));
  if (m === null) throw new Error(`${task.id}: the checks carry no canary`);
  return m[0];
}

/** Changes when a request, a check, a starting folder or the pinned commit changes: results from before and after must not be mixed. */
export async function tasksFingerprint(): Promise<string> {
  const h = createHash("sha256").update(MIZAN_COMMIT).update(MIZAN_REMOVED.join());
  const files = (await readdir(TASKS_DIR, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && !e.parentPath.includes("__pycache__")).map((e) => join(e.parentPath, e.name)).sort();
  for (const f of [...files, join(VERSUS_DIR, "lib", "node-kit.mjs"), join(VERSUS_DIR, "lib", "mizan_kit.py")]) h.update(f.slice(VERSUS_DIR.length)).update(await readFile(f));
  return h.digest("hex").slice(0, 16);
}

/** Exports the pinned mizan commit, cleaned, into `dest`. */
export async function exportMizan(mizanDir: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const tar = `${dest}.tar`;
  try {
    await exec("git", ["-C", mizanDir, "archive", "-o", tar, MIZAN_COMMIT]);
  } catch (err) {
    throw new Error(`cannot take commit ${MIZAN_COMMIT} from ${mizanDir}: ${err instanceof Error ? err.message : String(err)}`);
  }
  await exec("tar", ["-xf", tar, "-C", dest]);
  await rm(tar);
  for (const p of MIZAN_REMOVED) await rm(join(dest, p), { recursive: true, force: true });
}

/** The starting files of a task, without git. `mizanBase` is a folder made by {@link exportMizan}. */
export async function writeStart(task: Task, dest: string, mizanBase: string | null): Promise<void> {
  if (task.base === "mizan" && mizanBase === null) throw new Error(`${task.id} needs mizan`);
  await cp(task.base === "mizan" ? (mizanBase as string) : join(task.dir, "fixture"), dest, { recursive: true });
}

/** A solution ("reference", or the name of a wrong one) written over the starting files. */
export async function writeSolution(task: Task, name: string, dest: string, mizanBase: string | null): Promise<void> {
  await writeStart(task, dest, mizanBase);
  const wrong = task.wrong.find((w) => w.name === name);
  if (wrong === undefined && name !== "reference") throw new Error(`${task.id} has no solution called ${name}`);
  if (wrong?.base === "start") return;
  if (task.base === "fixture") await cp(join(task.dir, "reference"), dest, { recursive: true });
  // GIT_CEILING_DIRECTORIES: the folder may lie inside some other repository, and `git apply` would then skip every file without a word.
  else await exec("git", ["apply", "--whitespace=nowarn", join(task.dir, "reference.patch")], { cwd: dest, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dest) } });
  for (const e of wrong?.edits ?? []) {
    const path = join(dest, e.file);
    const text = await readFile(path, "utf8");
    if (text.split(e.find).length !== 2) throw new Error(`${task.id}/${name}: the text to replace is not exactly once in ${e.file}: ${e.find}`);
    await writeFile(path, text.replace(e.find, () => e.replace));
  }
}

export async function gitInit(dir: string): Promise<void> {
  const git = (...args: string[]): Promise<unknown> => exec("git", ["-c", "user.name=owner", "-c", "user.email=owner@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir });
  await git("init", "-q", "-b", "main");
  await git("add", "-A");
  await git("commit", "-q", "-m", "Starting point");
}
