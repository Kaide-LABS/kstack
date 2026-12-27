// Writes of files that a later process reads to know where a run stands: a crash or a kill at any moment leaves the old file or the new one, never half of one.

import { randomBytes } from "node:crypto";
import { appendFile, mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const RENAME_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
// A bounded backoff: 25, 50, 100, 200, 400 ms, then 500 ms a try, about 10 s in all (see RENAME_BUDGET_MS). The first version waited 5 x 50 ms, and
// a Windows process that kept build-turns.json open for a little over 200 ms (an indexer, an antivirus scan, a reader in another process) made a
// ledger write, and so the build turn, fail.
const RENAME_ATTEMPTS = 24;
const RENAME_FIRST_DELAY_MS = 25;
const RENAME_MAX_DELAY_MS = 500;

/** The time a rename that keeps being refused is retried for, in ms: the sum of the delays between its attempts. */
export const RENAME_BUDGET_MS = Array.from({ length: RENAME_ATTEMPTS - 1 }, (_, i) => renameDelayMs(i + 1)).reduce((a, b) => a + b, 0);

function renameDelayMs(failures: number): number {
  return Math.min(RENAME_MAX_DELAY_MS, RENAME_FIRST_DELAY_MS * 2 ** (failures - 1));
}

function errCode(err: unknown): string | undefined {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** What `renameWithRetry` and `writeDurably` use of the outside world; a test replaces them to simulate another process holding the file. */
export interface RenameDeps {
  readonly rename?: (from: string, to: string) => Promise<void>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Whether a refused rename is retried at all. Default: on Windows only. */
  readonly retry?: boolean;
}
/** The file `writeDurably` replaces: the new one gets its permissions and, where that is allowed, its owner. */
export interface LikeFile {
  readonly mode: number;
  readonly uid: number;
  readonly gid: number;
}

/** Windows can refuse a rename while another process (an indexer, an antivirus scan, a reader) holds the target open; retried with a bounded backoff. */
export async function renameWithRetry(from: string, to: string, deps: RenameDeps = {}): Promise<void> {
  const doRename = deps.rename ?? rename;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retry = deps.retry ?? process.platform === "win32";
  for (let attempt = 1; ; attempt += 1) {
    try {
      await doRename(from, to);
      return;
    } catch (err) {
      if (!retry || attempt >= RENAME_ATTEMPTS || !RENAME_RETRY_CODES.has(errCode(err) ?? "")) throw err;
      await sleep(renameDelayMs(attempt));
    }
  }
}

/** Writes `content` to `path` through a temp file, fsync and rename, so a crash leaves the old file or the new one, never half of one. */
export async function writeDurably(path: string, content: string | Uint8Array, deps: RenameDeps = {}, like?: LikeFile): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fh = await open(tmp, "w", like === undefined ? 0o666 : 0o600);
    try {
      await fh.writeFile(content);
      if (like !== undefined) {
        const now = await fh.stat();
        if (now.uid !== like.uid || now.gid !== like.gid) await fh.chown(like.uid, like.gid).catch(() => undefined);
        await fh.chmod(like.mode & 0o7777);
      }
      await fh.sync();
    } finally {
      await fh.close();
    }
    await renameWithRetry(tmp, path, deps);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
  if (process.platform !== "win32") {
    try {
      const dh = await open(dir, "r");
      try {
        await dh.sync();
      } finally {
        await dh.close();
      }
    } catch {
      // A directory fsync is best effort: some filesystems do not support it.
    }
  }
}

/**
 * As {@link writeDurably}, for a file that another program may have written and still have open, as an AI tool has its hand-over record. A program that lets
 * others write to the file but not rename it (many on Windows open files so) would otherwise make a finished turn fail: when every try to rename was refused
 * for that reason, the text is written into the file as it is.
 */
export async function writeDurablyOrInPlace(path: string, content: string, deps: RenameDeps = {}): Promise<void> {
  try {
    await writeDurably(path, content, deps);
  } catch (err) {
    if (!(deps.retry ?? process.platform === "win32") || !RENAME_RETRY_CODES.has(errCode(err) ?? "")) throw err;
    await writeFile(path, content, "utf8");
  }
}

/** Whether the file ends in the middle of a line, as a write that was cut off leaves it. */
async function endsMidLine(path: string): Promise<boolean> {
  try {
    const fh = await open(path, "r");
    try {
      const { size } = await fh.stat();
      if (size === 0) return false;
      const last = Buffer.alloc(1);
      await fh.read(last, 0, 1, size - 1);
      return last[0] !== 0x0a;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

/** Appends one line to a file of lines. After half a line that a killed process left it begins a new one: the two would be one damaged line, and both lost. */
export async function appendLine(path: string, line: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${(await endsMidLine(path)) ? "\n" : ""}${line}\n`, "utf8");
}
