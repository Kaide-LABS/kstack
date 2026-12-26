// The parallel-parts gate record (SW5 build plan, sections 4 and 5, step 10). It lives in the user's OSA folder, `~/.osa/parallel-gate.json` (or the
// path in `OSA_PARALLEL_GATE`), never in a project, so a builder or reviewer agent working in a project cannot write it while its provider sandboxes writes to the project (a provider that does not sandbox writes could, in principle, write it). Only the gate harness (step 11)
// writes it, through writeParallelGate. Parallel building is allowed only while the record is valid, passed 3 of 3 runs or more with every run passed,
// checked a resume, and was made by this same OSA build: its `osa_build_hash` is the source hash the running build's stamp carries (`osa doctor`
// shows it). A build with no stamp, or a stamp that covers no files, is never allowed. Absent, unreadable or invalid = not allowed, and the reason says so.

import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { type BuildStamp, checkBuildFreshness, isRunningFromDist, packageRoot, readBuildStamp, startupBuildStamp } from "../verify/build-stamp.ts";

export const PARALLEL_GATE_MIN_RUNS = 3;
/** The environment variable that sets the gate record's path (tests and the harness). */
export const PARALLEL_GATE_ENV = "OSA_PARALLEL_GATE";
/** The reason parallel building is refused when no gate has been passed (or none can be located). */
export const GATE_NOT_PASSED = "the parallel-parts gate has not been passed";
const EMPTY_INPUT_DIGEST = createHash("sha256").digest("hex");

export const ParallelGate = z.strictObject({
  schema_version: z.literal(1),
  /** ISO-8601 UTC. */
  passed_at: z.iso.datetime(),
  osa_build_hash: z.string().regex(/^[0-9a-f]{64}$/),
  runs_passed: z.number().int().min(0),
  runs_total: z.number().int().min(0),
  resume_checked: z.boolean(),
});
export type ParallelGate = z.infer<typeof ParallelGate>;

export type ParallelGateRead =
  | { readonly kind: "absent" }
  | { readonly kind: "unlocated"; readonly reason: string }
  | { readonly kind: "invalid"; readonly reason: string }
  | { readonly kind: "ok"; readonly record: ParallelGate };

export type ParallelGateCheck = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/** Raised when the record's path cannot be chosen: under the test runner with neither an explicit path nor the override. */
export class ParallelGateLocationError extends Error {}

/**
 * True when this process looks like a test run. Copied from the global memory database's guard (src/memory/global/db.ts), which this module does
 * not import: that module loads node:sqlite, which the parallel-off path must never reach. Pure.
 */
function underTestRunner(env: NodeJS.ProcessEnv, execArgv: readonly string[], argv1: string | undefined): boolean {
  if (env["NODE_TEST_CONTEXT"] !== undefined) return true;
  if (execArgv.some((a) => a === "--test" || a.startsWith("--test-"))) return true;
  return argv1 !== undefined && /\.test\.[cm]?[jt]s$/.test(argv1);
}

/**
 * The path of the gate record: the explicit path, else `OSA_PARALLEL_GATE`, else `~/.osa/parallel-gate.json`. Under the test runner with neither of
 * the first two, it throws rather than touch the real home. Pure given its inputs.
 */
export function parallelGatePath(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  if (explicit !== undefined && explicit.trim() !== "") return explicit;
  const fromEnv = env[PARALLEL_GATE_ENV];
  if (fromEnv !== undefined && fromEnv.trim() !== "") return fromEnv;
  const real = env === process.env;
  if (underTestRunner(env, real ? process.execArgv : [], real ? process.argv[1] : undefined)) {
    throw new ParallelGateLocationError("no gate path is set under the test runner");
  }
  return join(homedir(), ".osa", "parallel-gate.json");
}

/** The build hash the gate compares: the running build's stamp hash, or null when the stamp cannot vouch for any source. Pure. */
export function usableBuildHash(stamp: BuildStamp | null): string | null {
  if (stamp === null || stamp.file_count < 1) return null;
  if (stamp.source_hash === EMPTY_INPUT_DIGEST || !/^[0-9a-f]{64}$/.test(stamp.source_hash)) return null;
  return stamp.source_hash;
}

/** Where {@link runningBuildStamp} looks: the package root, whether this process runs `dist/`, and the stamp it started with. Each defaults to the real process. */
export interface RunningStampOptions {
  readonly root?: string;
  readonly runningFromDist?: boolean;
  readonly startupStamp?: BuildStamp | null;
}

/**
 * The build stamp this process is checked against. Running the compiled `dist/`, it is the stamp the process STARTED with: a stamp written to disk
 * after start belongs to another build. Running straight from `src/`, `dist/build-stamp.json` is used only while `dist/` matches `src/`; otherwise null.
 */
export function runningBuildStamp(opts: RunningStampOptions = {}): BuildStamp | null {
  if (opts.runningFromDist ?? isRunningFromDist()) return opts.startupStamp !== undefined ? opts.startupStamp : startupBuildStamp();
  const root = opts.root ?? packageRoot();
  if (checkBuildFreshness({ root, runningFromDist: false }).status !== "fresh") return null;
  return readBuildStamp(root);
}

/** Reads the gate record. Never throws: an unreadable or invalid file is `invalid`, a missing one `absent`, and no locatable path `unlocated`. */
export async function readParallelGate(explicit?: string): Promise<ParallelGateRead> {
  let path: string;
  try {
    path = parallelGatePath(explicit);
  } catch (err) {
    if (err instanceof ParallelGateLocationError) return { kind: "unlocated", reason: err.message };
    throw err;
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
    return { kind: "invalid", reason: `it could not be read (${err instanceof Error ? err.message : String(err)})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "invalid", reason: "it is not valid JSON" };
  }
  const checked = ParallelGate.safeParse(parsed);
  if (!checked.success) return { kind: "invalid", reason: "it does not match the gate record schema" };
  return { kind: "ok", record: checked.data };
}

/** Writes the gate record to `path`. Only the gate harness calls this. Refuses an invalid record, and writes nothing then. */
export async function writeParallelGate(path: string, record: ParallelGate): Promise<void> {
  const checked = ParallelGate.parse(record);
  await mkdir(dirname(path), { recursive: true });
  await writeDurably(path, `${JSON.stringify(checked, null, 2)}\n`);
}

/** Decides whether a gate read allows parallel building under the running build's stamp. Pure. */
export function parallelGateCheck(read: ParallelGateRead, stamp: BuildStamp | null): ParallelGateCheck {
  if (read.kind === "absent" || read.kind === "unlocated") return { allowed: false, reason: GATE_NOT_PASSED };
  if (read.kind === "invalid") return { allowed: false, reason: `the parallel-parts gate record is not valid (${read.reason})` };
  const buildHash = usableBuildHash(stamp);
  if (buildHash === null) return { allowed: false, reason: "this KStack build has no usable build stamp (dist/build-stamp.json), so the parallel-parts gate cannot apply to it" };
  const gate = read.record;
  if (gate.osa_build_hash !== buildHash) return { allowed: false, reason: "the parallel-parts gate was passed by a different KStack build, so it does not apply to this one" };
  if (gate.runs_total < PARALLEL_GATE_MIN_RUNS) return { allowed: false, reason: `the parallel-parts gate recorded ${String(gate.runs_total)} run(s); at least ${String(PARALLEL_GATE_MIN_RUNS)} are needed` };
  if (gate.runs_passed !== gate.runs_total) return { allowed: false, reason: `the parallel-parts gate passed ${String(gate.runs_passed)} of ${String(gate.runs_total)} runs; all must pass` };
  if (!gate.resume_checked) return { allowed: false, reason: "the parallel-parts gate did not check resuming a stopped part" };
  return { allowed: true };
}

/**
 * The gate check for this run: the record at `explicit` (or the default location), against the running build's stamp. The pipeline calls it once
 * per run and carries the answer through every phase; nothing re-reads it.
 */
export async function checkParallelGate(explicit?: string, stamp: BuildStamp | null = runningBuildStamp()): Promise<ParallelGateCheck> {
  return parallelGateCheck(await readParallelGate(explicit), stamp);
}
