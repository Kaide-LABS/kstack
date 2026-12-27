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

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { LedgerError } from "../domain/errors.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import { SESSION_SUPPORT_KINDS } from "../domain/session.ts";
import { writeDurably } from "../util/durable-write.ts";
import { buildTurnsPath } from "../util/paths.ts";

export { RENAME_BUDGET_MS, renameWithRetry, writeDurably, type LikeFile, type RenameDeps } from "../util/durable-write.ts";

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
export function upsertTurnLedgerEntry(repoDir: string, osaRunId: string, entry: TurnLedgerEntry): Promise<void> {
  return inOrder(repoDir, osaRunId, () => upsertNow(repoDir, osaRunId, entry));
}

async function inOrder(repoDir: string, osaRunId: string, write: () => Promise<void>): Promise<void> {
  const key = resolve(buildTurnsPath(repoDir, osaRunId));
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(write);
  writeChains.set(key, next);
  try {
    await next;
  } finally {
    if (writeChains.get(key) === next) writeChains.delete(key);
  }
}

/**
 * Makes the ledger, with no turn in it, when the folder has none for this run. A part gets it before it is noted as started, so a part that is noted as
 * started always has a ledger: an empty one says that no turn was begun, a missing one that the record was lost.
 */
export async function ensureTurnLedger(repoDir: string, osaRunId: string): Promise<void> {
  await inOrder(repoDir, osaRunId, async () => {
    if ((await readTurnLedger(repoDir, osaRunId)) !== null) return;
    const empty: BuildTurnLedger = { schema_version: 1, osa_run_id: osaRunId, entries: [] };
    await writeDurably(buildTurnsPath(repoDir, osaRunId), JSON.stringify(empty, null, 2) + "\n");
  });
}
