// The durable build-turn ledger: `.osa/runs/<osa-run-id>/build-turns.json`, one entry per dispatched build-turn attempt.
//
// `runDispatch` writes a turn's entry (slot, provider, session id, `head_before`, state `started`) and flushes it to disk BEFORE the provider
// process is spawned, and updates it when the turn ends. A turn whose OSA process died before that update therefore stays `started`, and
// Phase 3's resume reads this file to find that unfinished turn and the session to reopen. `resume-state.json` is deliberately left untouched
// (no new field), so runs recorded before the ledger existed still load exactly as before.
//
// Two optional fields let a resume tell the commits a cut-off turn made from commits made by anyone else (`src/dispatch/cut-off-work.ts`):
// `head_after` is HEAD when the attempt stopped, written with the final update of every attempt (a stall, the ceiling, a failure, or completion),
// and `reconcile_from` is the commit a resumed attempt's record is reconciled from (where the turn first started), written before the spawn only
// when the commits made since then were shown to belong to the turn or were accepted by a person. An attempt OSA never saw end has no `head_after`,
// and an entry written before these fields existed has neither: nothing is assumed for those.
//
// Writes are durable (temp file, fsync, rename, then a directory fsync on POSIX) and serialised per path inside this process, so two upserts
// never interleave and a crash leaves either the old file or the new one. A file that exists but does not parse is never overwritten, and
// entries are never deleted.

import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { LedgerError } from "../domain/errors.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import { SESSION_SUPPORT_KINDS } from "../domain/session.ts";
import { buildTurnsPath } from "../util/paths.ts";

export const TURN_STATES = ["started", "completed", "failed", "stopped"] as const;
export type TurnState = (typeof TURN_STATES)[number];

const Oid = z.string().regex(/^[0-9a-f]{40,64}$/);

const TurnLedgerSession = z
  .strictObject({
    support: z.enum(SESSION_SUPPORT_KINDS),
    id: z.string().min(1).nullable(),
    mode: z.enum(["create", "reopen", "none"]),
  })
  // A caller-chosen provider may also carry no id: the re-run after it refused a created id (OpenCode 1.x) runs without a session.
  .refine((s) => s.support !== "none" || s.id === null, { message: "session.id must be null when session.support is \"none\"", path: ["id"] })
  .refine((s) => (s.mode === "none") === (s.id === null), { message: "session.mode must be \"none\" exactly when session.id is null", path: ["mode"] });

export const TurnLedgerEntry = z.strictObject({
  phase: z.number().int().min(1),
  phase_run_id: z.uuid(),
  /** The part of a phase built at once this attempt belongs to (`p<phase>-<letter>`, `./parts-index.ts`). Absent for a sequential phase and in every entry written before parts existed. */
  part: z
    .string()
    .regex(/^p[1-9][0-9]*-[a-e]$/)
    .optional(),
  /** `TurnRequest.turnIndex` (the attempt counter). */
  turn_index: z.number().int().min(0),
  /** Position of the slot in `planTurnSequence(...)`. */
  slot_index: z.number().int().min(0),
  archetype: z.enum(["executor", "reviewer"]),
  provider: ProviderIdSchema,
  /** The model the attempt ran on (its seat or override), null for the provider's default. Absent in entries written before this field existed. */
  model: z.string().min(1).nullable().optional(),
  session: TurnLedgerSession,
  state: z.enum(TURN_STATES),
  head_before: Oid,
  /** HEAD when the attempt stopped; absent while it runs, after a crash, and in entries written before this field existed. */
  head_after: Oid.optional(),
  /** Resumed attempts only: where the turn first started, the base its record is reconciled from. */
  reconcile_from: Oid.optional(),
  commits: z.array(Oid),
  /** Repo-relative POSIX path of this attempt's hand-over record. */
  handoff_path: z.string().min(1),
  /** `"fix"` for the one bounded fix turn after a failing test-suite run; `"spec_fix"` for the corrective reviewer attempt after an unmapped criterion; absent otherwise. */
  purpose: z.enum(["fix", "spec_fix"]).optional(),
  /** FailureKind of a failed/stopped turn, else null. */
  failure_kind: z.string().nullable(),
  /** ISO-8601 UTC. */
  started_at: z.string().min(1),
  ended_at: z.string().nullable(),
  /**
   * Builder turns of a part only, by Harnessify's own clock (ISO-8601 UTC): when the turn got its provider slot (`started_at` is taken before that wait), and
   * when its provider process ended. Null when it has not happened, so a closed entry with a null `process_ended_at` ran no process. Both are absent in every
   * other turn, and in entries written before these fields existed, about which they say nothing.
   */
  slot_granted_at: z.string().nullable().optional(),
  process_ended_at: z.string().nullable().optional(),
});
export type TurnLedgerEntry = z.infer<typeof TurnLedgerEntry>;

export const BuildTurnLedger = z.strictObject({
  schema_version: z.literal(1),
  osa_run_id: z.uuid(),
  entries: z.array(TurnLedgerEntry),
});
export type BuildTurnLedger = z.infer<typeof BuildTurnLedger>;

function isFileNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT";
}

/** null when the file is absent; throws LedgerError when it exists but does not parse. */
export async function readTurnLedger(repoDir: string, osaRunId: string): Promise<BuildTurnLedger | null> {
  const path = buildTurnsPath(repoDir, osaRunId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isFileNotFound(err)) return null;
    throw new LedgerError(`The build-turn ledger ${path} could not be read: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new LedgerError(`The build-turn ledger ${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
  const result = BuildTurnLedger.safeParse(parsed);
  if (!result.success) {
    throw new LedgerError(`The build-turn ledger ${path} does not match its schema: ${z.prettifyError(result.error)}`, { path });
  }
  return result.data;
}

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
export async function writeDurably(path: string, content: string, deps: RenameDeps = {}, like?: LikeFile): Promise<void> {
  const dir = dirname(path);
  await mkdir(dir, { recursive: true });
  const tmp = `${path}.${String(process.pid)}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fh = await open(tmp, "w", like === undefined ? 0o666 : 0o600);
    try {
      await fh.writeFile(content, "utf8");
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

/** Pending writes per absolute ledger path, so two upserts in this process never interleave. */
const writeChains = new Map<string, Promise<void>>();

async function upsertNow(repoDir: string, osaRunId: string, entry: TurnLedgerEntry): Promise<void> {
  const path = buildTurnsPath(repoDir, osaRunId);
  const checked = TurnLedgerEntry.safeParse(entry);
  if (!checked.success) {
    throw new LedgerError(`A build-turn ledger entry for ${path} does not match its schema: ${z.prettifyError(checked.error)}`, { path });
  }
  const existing = await readTurnLedger(repoDir, osaRunId);
  const entries = (existing?.entries ?? []).filter((e) => !(e.phase_run_id === entry.phase_run_id && e.turn_index === entry.turn_index));
  const at = (existing?.entries ?? []).findIndex((e) => e.phase_run_id === entry.phase_run_id && e.turn_index === entry.turn_index);
  if (at === -1) entries.push(checked.data);
  else entries.splice(at, 0, checked.data);
  const ledger: BuildTurnLedger = { schema_version: 1, osa_run_id: osaRunId, entries };
  try {
    await writeDurably(path, JSON.stringify(ledger, null, 2) + "\n");
  } catch (err) {
    throw new LedgerError(`The build-turn ledger ${path} could not be written: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
}

/** Inserts or replaces the entry with the same (phase_run_id, turn_index), then writes durably. Serialised per path inside this process. */
export async function upsertTurnLedgerEntry(repoDir: string, osaRunId: string, entry: TurnLedgerEntry): Promise<void> {
  const key = resolve(buildTurnsPath(repoDir, osaRunId));
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(() => upsertNow(repoDir, osaRunId, entry));
  writeChains.set(key, next);
  try {
    await next;
  } finally {
    if (writeChains.get(key) === next) writeChains.delete(key);
  }
}
