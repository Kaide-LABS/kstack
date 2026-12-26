// Implements PHASE_1_SPEC.md §6.4 -- FM6 [DET]
//
// The exclusive on-disk run lock. V1's handoff model is strictly sequential, one agent active at
// a time (PRD §3 item 8); this primitive enforces that rather than assuming it. Acquisition uses
// `fs.open(path, "wx")`, an atomic filesystem primitive -- an `existsSync` check followed by a
// write would be a check-then-act race and is forbidden.
//
// Reclaiming a stale lock is the one operation here that can BREAK the invariant rather than
// enforce it, so every reclaim decision is biased toward refusing: see `reclaimIfStaleOrThrow` and
// `processLivenessVerdict` for why "the liveness probe failed" and "the lock was minted on another
// host" are both treated as held, never as stale.

import { readFileSync } from "node:fs";
import { mkdir, open, readFile, stat, unlink, utimes } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { InternalError, LockHeldError } from "../domain/errors.ts";
import { osaDir, runLockPath } from "./paths.ts";
import { beganAt, ownStart } from "./process-tree.ts";

/** The contents of a held run lock. */
export interface LockInfo {
  readonly pid: number;
  readonly runId: string;
  readonly host: string;
  readonly acquiredAt: string;
  /** Which start of the computer the lock is from: Linux's own name for it, and how many seconds the computer had been running. Absent in older locks. */
  readonly bootId?: string;
  readonly uptime?: number;
  /** When the holder's process began ({@link ownStart}), to tell it from a later program with its number. Absent in older locks. */
  readonly born?: string;
}

/** Linux names every start of the computer; null elsewhere. */
export function currentBootId(): string | null {
  try {
    return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
  } catch {
    return null;
  }
}

/**
 * True when the lock is from another start of the computer: then the program that has its process number now is not its holder. It can also be from another
 * computer of the same name (containers, copies of a virtual machine) that shares this folder, so its holder may be at work: see {@link staysSilent}.
 */
function fromAnotherStart(info: LockInfo): boolean {
  const boot = currentBootId();
  return (info.bootId !== undefined && boot !== null && info.bootId !== boot) || (info.uptime !== undefined && uptime() < info.uptime);
}

/** The holder touches its lock this often, as an owner does its run (src/osa/run-owner.ts). */
const LOCK_BEAT_MS = 2_000;
/** A lock from another start that nobody touched for so long has no holder any more. */
export const LOCK_SILENT_MS = 30_000;
const beats = new Map<string, () => Promise<void>>();

function startBeat(lockPath: string): void {
  let touching: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    const now = new Date();
    touching = utimes(lockPath, now, now).catch(() => undefined);
  }, LOCK_BEAT_MS);
  timer.unref();
  beats.set(lockPath, () => {
    clearInterval(timer);
    beats.delete(lockPath);
    return touching;
  });
}

/** Whether nobody touches the lock for `ms`. Its time is compared only with itself, so no clock has to be right. Reading it first makes a network folder look again. */
async function staysSilent(lockPath: string, ms: number): Promise<boolean> {
  process.stderr.write(`osa: checking whether the build that holds ${lockPath} still works. This can take half a minute.\n`);
  const touched = (): Promise<number | null> => readFile(lockPath).then(() => stat(lockPath)).then((s) => s.mtimeMs, () => null);
  const first = await touched();
  for (const from = performance.now(); performance.now() - from < ms; ) {
    await new Promise((r) => setTimeout(r, 250));
    if ((await touched()) !== first) return false;
  }
  return true;
}

function isNodeError(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

function parseLockInfo(raw: string): LockInfo | null {
  try {
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) {
      return null;
    }
    const d = data as Record<string, unknown>;
    if (
      typeof d["pid"] === "number" &&
      typeof d["runId"] === "string" &&
      typeof d["host"] === "string" &&
      typeof d["acquiredAt"] === "string"
    ) {
      return { pid: d["pid"], runId: d["runId"], host: d["host"], acquiredAt: d["acquiredAt"], ...(typeof d["bootId"] === "string" ? { bootId: d["bootId"] } : {}), ...(typeof d["uptime"] === "number" ? { uptime: d["uptime"] } : {}), ...(typeof d["born"] === "string" ? { born: d["born"] } : {}) };
    }
    return null;
  } catch {
    return null;
  }
}

/** `wx`-creates the lock file with `info`'s contents. Returns `"exists"` on `EEXIST`. */
async function tryCreateLockFile(lockPath: string, info: LockInfo): Promise<"created" | "exists"> {
  let handle;
  try {
    // [DET] atomic exclusive create -- an existsSync-then-write race is forbidden.
    handle = await open(lockPath, "wx");
  } catch (err) {
    if (isNodeError(err) && err.code === "EEXIST") {
      return "exists";
    }
    throw new InternalError(
      `Failed to create lock file ${lockPath}: ${err instanceof Error ? err.message : String(err)}`,
      { lockPath },
    );
  }
  try {
    await handle.writeFile(JSON.stringify(info, null, 2) + "\n", "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  return "created";
}

/**
 * Inspects the existing lock at `lockPath` (already known to exist via a prior `EEXIST`) and
 * decides whether it may be reclaimed. Throws {@link LockHeldError} when the lock must be left
 * alone; otherwise unlinks it (stale or corrupt) so the caller can retry the create exactly once.
 *
 * Reclaiming means unlinking a file another process may still be relying on, so the decision is
 * deliberately asymmetric: it unlinks only on *positive* evidence that the holder is gone. Three
 * distinct refusals, in order:
 *
 * 1. **Cross-host.** A pid is only meaningful on the machine that minted it. If `info.host` is not
 *    this machine's `hostname()` -- which happens whenever `.osa` lives on a shared or
 *    network filesystem -- there is nothing local to probe, and probing anyway would almost always
 *    report "not found" and steal a lock held by a live process on the other host. Refuse without
 *    probing, and name both hosts so an operator can actually diagnose it.
 * 2. **Alive.** The usual case: the holder's pid answers the probe. When that process did not begin when the holder's did, it is a later program with the same
 *    number: then the lock is held only as long as somebody touches it. When the lock is from another start of the computer that pid is another program's: then
 *    the lock is held as long as somebody touches it, or when this computer was already running as it was made (so it is another computer's), whatever its process began.
 * 3. **Indeterminate.** The probe failed for a reason that is neither "no such process" nor
 *    "exists but not yours" (see {@link processLivenessVerdict}). A failed probe is not evidence of
 *    death, so it must never license a reclaim.
 *
 * Only one process at a time takes a stale lock away, and only the very lock it judged: another one that judged the same lock may act late, and would
 * unlink the new holder's.
 *
 * `silentMs` is a test seam. `killFn` is a test seam only, threaded to {@link processLivenessVerdict}; it defaults to the real
 * `process.kill`, so `acquireRunLock`'s call site -- which never passes it -- is byte-identical to
 * before this parameter existed. Exported for the same reason: the indeterminate branch is
 * unreachable from `acquireRunLock`'s fixed two-argument public signature, which this hardening
 * fix is not permitted to change.
 */
export async function reclaimIfStaleOrThrow(lockPath: string, killFn: KillProbeFn = defaultKillProbe, silentMs = LOCK_SILENT_MS): Promise<void> {
  let raw = await readLock(lockPath);
  // Its maker may be writing it at this moment.
  if (raw !== null && parseLockInfo(raw) === null) {
    await new Promise((r) => setTimeout(r, 1_000));
    raw = await readLock(lockPath);
  }
  // Disappeared since the EEXIST -- nothing to reclaim; retry the create.
  if (raw === null) return;

  const parsed = parseLockInfo(raw);
  if (parsed === null) {
    process.stderr.write(`osa: lock file ${lockPath} is corrupt; treating as stale.\n`);
  } else {
    const localHost = hostname();
    if (parsed.host !== localHost) {
      throw new LockHeldError(
        `Run lock at ${lockPath} was acquired on host "${parsed.host}" by pid ${parsed.pid} ` +
          `(acquired at ${parsed.acquiredAt}), but this machine is host "${localHost}". A pid from ` +
          `another host cannot be checked from here, so the lock is treated as held rather than ` +
          `reclaimed. If host "${parsed.host}" is genuinely gone, delete ${lockPath} by hand.`,
        {
          holderPid: parsed.pid,
          holderHost: parsed.host,
          localHost,
          acquiredAt: parsed.acquiredAt,
          lockPath,
          reason: "cross-host",
        },
      );
    }

    let liveness = processLivenessVerdict(parsed.pid, killFn);
    const otherStart = fromAnotherStart(parsed);
    const ranBefore = Date.parse(parsed.acquiredAt) > Date.now() - uptime() * 1000;
    if (liveness !== "dead" && otherStart && !ranBefore && (await staysSilent(lockPath, silentMs))) liveness = "dead";
    // Its number is another program's now. The silence is asked for too: a holder in another container has a number that means nothing here.
    // The system cannot tell the start of a program that ended while it was asked. On Windows such a short one (a `git` command) often has the number of a build
    // that was killed a moment ago. So the number is looked up again: when nobody has it any more, the holder is gone for certain.
    for (let ask = 0; ask < 3 && liveness === "alive" && !otherStart && parsed.born !== undefined; ask++) {
      const same = await beganAt(parsed.pid, parsed.born);
      if (same === true) break;
      if (same === false && (await staysSilent(lockPath, silentMs))) liveness = "dead";
      else liveness = processLivenessVerdict(parsed.pid, killFn);
      if (same === false) break;
    }
    if (liveness === "alive") {
      throw new LockHeldError(
        `Run lock at ${lockPath} is held by pid ${parsed.pid} (acquired at ${parsed.acquiredAt}).` +
          (otherStart ? ` It may be a build on another computer or container that is also called "${localHost}". If that build is gone, delete ${lockPath} by hand.` : ""),
        { holderPid: parsed.pid, acquiredAt: parsed.acquiredAt, lockPath, reason: "holder-alive" },
      );
    }
    if (liveness === "indeterminate") {
      throw new LockHeldError(
        `Run lock at ${lockPath} is held by pid ${parsed.pid} (acquired at ${parsed.acquiredAt}) and ` +
          `its liveness could not be determined -- the process probe failed for a reason other than ` +
          `"no such process". Refusing to reclaim: a failed probe is not evidence the holder is gone. ` +
          `If pid ${parsed.pid} is genuinely gone, delete ${lockPath} by hand.`,
        {
          holderPid: parsed.pid,
          acquiredAt: parsed.acquiredAt,
          lockPath,
          reason: "liveness-indeterminate",
        },
      );
    }
  }

  const taking = `${lockPath}.taking`;
  try {
    await (await open(taking, "wx")).close();
  } catch (err) {
    if (!(isNodeError(err) && err.code === "EEXIST")) throw new InternalError(`Failed to create ${taking}: ${err instanceof Error ? err.message : String(err)}`, { lockPath });
    throw new LockHeldError(`Another process is taking over the run lock at ${lockPath} at this moment. Try again. If this message stays, delete ${taking} by hand.`, { lockPath });
  }
  try {
    const now = await readLock(lockPath);
    if (now !== null && now !== raw) throw new LockHeldError(`Run lock at ${lockPath} was re-acquired by another process during reclaim.`, { lockPath });
    await removeFile(lockPath);
  } finally {
    await removeFile(taking);
  }
}

/** The text of the lock file, or null when there is none. */
async function readLock(lockPath: string): Promise<string | null> {
  try {
    return await readFile(lockPath, "utf8");
  } catch (err) {
    if (isNodeError(err) && err.code === "ENOENT") return null;
    throw new InternalError(`Failed to read lock file ${lockPath}: ${err instanceof Error ? err.message : String(err)}`, { lockPath });
  }
}

/** Unlinks a lock file. Absent is not an error. */
async function removeFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if (!(isNodeError(err) && err.code === "ENOENT")) throw new InternalError(`Failed to unlink lock file ${path}: ${err instanceof Error ? err.message : String(err)}`, { lockPath: path });
  }
}

/**
 * Acquires the exclusive run lock for `repoDir`. On contention with a live holder, throws
 * {@link LockHeldError} naming the holding pid and `acquiredAt`. A lock whose pid is dead (or
 * whose contents are corrupt) is reclaimed automatically, with exactly one retry; a second
 * `EEXIST` after reclaim means another process won the race and also throws {@link LockHeldError}.
 */
export async function acquireRunLock(repoDir: string, runId: string): Promise<LockInfo> {
  await mkdir(osaDir(repoDir), { recursive: true });
  return acquireLockAt(runLockPath(repoDir), runId);
}

/**
 * Acquires the exclusive lock file at `lockPath` (the run lock's format and stale-lock rules, for any holder: a SW5 part holds one while its
 * builder runs). Same contention and reclaim behaviour as {@link acquireRunLock}. The folder of `lockPath` must exist.
 */
export async function acquireLockAt(lockPath: string, runId: string): Promise<LockInfo> {
  const boot = currentBootId();
  const born = await ownStart();
  const info: LockInfo = {
    pid: process.pid,
    runId,
    host: hostname(),
    acquiredAt: new Date().toISOString(),
    ...(boot !== null ? { bootId: boot } : {}),
    uptime: uptime(),
    ...(born !== null ? { born } : {}),
  };

  if ((await tryCreateLockFile(lockPath, info)) === "created") {
    startBeat(lockPath);
    return info;
  }

  await reclaimIfStaleOrThrow(lockPath);

  if ((await tryCreateLockFile(lockPath, info)) === "created") {
    startBeat(lockPath);
    return info;
  }
  throw new LockHeldError(
    `Run lock at ${lockPath} was re-acquired by another process during reclaim.`,
    { lockPath },
  );
}

/** Releases the lock file at `lockPath`, whoever holds it. Absent is not an error. Callers release only what they acquired. */
export async function releaseLockAt(lockPath: string): Promise<void> {
  await beats.get(lockPath)?.();
  await removeFile(lockPath);
}

/** Reads the current lock, if any. Returns `null` when absent or unparseable -- never throws for those cases. */
export async function readRunLock(repoDir: string): Promise<LockInfo | null> {
  const lockPath = runLockPath(repoDir);
  const raw = await readLock(lockPath);
  return raw === null ? null : parseLockInfo(raw);
}

/**
 * Releases the run lock, but only if it belongs to `runId`. Releasing another run's lock throws
 * {@link InternalError}. Unlinking an already-absent (or unparseable) lock is a no-op, not an error.
 */
export async function releaseRunLock(repoDir: string, runId: string): Promise<void> {
  const lockPath = runLockPath(repoDir);
  const existing = await readRunLock(repoDir);
  if (existing === null) {
    return;
  }
  if (existing.runId !== runId) {
    throw new InternalError(
      `Refusing to release run lock at ${lockPath}: it belongs to run ${existing.runId}, not ${runId}.`,
      { lockPath, ownerRunId: existing.runId, requestedRunId: runId },
    );
  }
  await releaseLockAt(lockPath);
}

/**
 * The three genuinely distinguishable outcomes of probing a pid. Note that `"indeterminate"` is
 * not a fourth shade of `"dead"`: it means the probe itself failed, which says nothing at all
 * about the process. Collapsing it into `"dead"` is what lets a lock be stolen from a live holder.
 */
export type ProcessLivenessVerdict = "alive" | "dead" | "indeterminate";

/** The `process.kill(pid, 0)`-shaped probe {@link processLivenessVerdict} uses. Injectable for tests. */
export type KillProbeFn = (pid: number, signal: 0) => void;

const defaultKillProbe: KillProbeFn = (pid, signal) => {
  process.kill(pid, signal);
};

/**
 * Classifies `pid` using `process.kill(pid, 0)`'s throws-or-not-and-errno contract:
 *
 * - no throw, or `EPERM` (the process exists but belongs to another user) => `"alive"`;
 * - `ESRCH`, the one documented "no such process" errno => `"dead"`;
 * - anything else -- a different errno, or a throw that is not a Node errno object at all =>
 *   `"indeterminate"`. The probe failed; that is a fact about the probe, not about the process.
 *
 * Only `"dead"` is positive evidence that a lock's holder is gone. {@link reclaimIfStaleOrThrow}
 * relies on that: it reclaims on `"dead"` and refuses on the other two, reporting which of the two
 * it hit. `killFn` is a test seam and defaults to the real `process.kill`.
 */
export function processLivenessVerdict(pid: number, killFn: KillProbeFn = defaultKillProbe): ProcessLivenessVerdict {
  try {
    killFn(pid, 0);
    return "alive";
  } catch (err) {
    if (!isNodeError(err)) {
      return "indeterminate";
    }
    if (err.code === "ESRCH") {
      return "dead";
    }
    if (err.code === "EPERM") {
      return "alive";
    }
    return "indeterminate";
  }
}

/**
 * True iff a process with `pid` is not known to be gone. A thin fail-safe wrapper over
 * {@link processLivenessVerdict}: only the definitive `"dead"` verdict returns `false`, so an
 * indeterminate probe reads as `true` ("can't tell" must never be actioned as "gone"). The two
 * verdicts this function already got right -- no throw or `EPERM` => `true`, `ESRCH` => `false` --
 * are unchanged. Callers needing to know *why* a pid was treated as alive should call
 * {@link processLivenessVerdict} directly.
 */
export function isProcessAlive(pid: number, killFn: KillProbeFn = defaultKillProbe): boolean {
  return processLivenessVerdict(pid, killFn) !== "dead";
}
