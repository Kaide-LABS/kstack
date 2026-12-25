// The index of the parts one OSA run builds at once: `.osa/runs/<osa-run-id>/parts.json` (SW5 build plan, step 1).
//
// A part is one builder working in its own worktree on one phase. Its name carries the phase (`p<phase>-<letter>`, e.g. `p1-a`), so a name is
// unique across phases and passes the worktree registry's name rule. A phase has at most MAX_PARTS (five) parts, lettered A to E, and every
// part has its own phase run id.
//
// The file is written with `writeDurably` (temp file, fsync, rename), so a crash leaves the old file or the new one. One that exists but does
// not parse, does not match the schema, or belongs to another run is never read as empty and never overwritten: the operation stops and names it.

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { InternalError } from "../domain/errors.ts";
import { ProviderIdSchema, SecondPass } from "../domain/run.ts";
import { partsIndexPath } from "../util/paths.ts";
import { writeDurably } from "./turn-ledger.ts";

import { MAX_PARTS, PART_LETTERS, type PartLetter } from "../domain/part-limits.ts";

export { MAX_PARTS, PART_LETTERS, type PartLetter };

export const PART_STATES = ["pending", "running", "built", "stopped", "failed"] as const;
export type PartState = (typeof PART_STATES)[number];

/**
 * The state changes a part may make. A part is recorded pending, runs, and ends built or failed (final, bar the one automatic retry above). A stopped part runs again, and
 * may still fail. Any other change is refused, and so is a part whose phase run id changes. Keeping a state is always allowed.
 */
export const PART_STATE_CHANGES: Readonly<Record<PartState, readonly PartState[]>> = {
  pending: ["running", "failed"],
  running: ["built", "stopped", "failed"],
  stopped: ["running", "failed"],
  built: [],
  // A failed part is final, except that the swarm's one automatic retry re-opens it as stopped (`runParts`); it never runs straight from failed.
  failed: ["stopped"],
};

function nameFor(phase: number, letter: string): string {
  return `p${String(phase)}-${letter.toLowerCase()}`;
}

/** The name of one part of one phase, e.g. `partName(1, "A")` is `p1-a`. Throws for a phase below 1 or a letter outside A to D. */
export function partName(phase: number, letter: PartLetter): string {
  if (!Number.isInteger(phase) || phase < 1) throw new InternalError(`A part's phase must be a whole number from 1; got ${String(phase)}.`, { phase });
  if (!(PART_LETTERS as readonly string[]).includes(letter)) throw new InternalError(`A part's letter must be one of ${PART_LETTERS.join(", ")}; got ${String(letter)}.`, { letter });
  return nameFor(phase, letter);
}

export const PartsIndexEntry = z
  .strictObject({
    phase: z.number().int().min(1),
    part: z.enum(PART_LETTERS),
    name: z.string().min(1),
    phase_run_id: z.uuid(),
    state: z.enum(PART_STATES),
    /** ISO-8601 UTC. */
    updated_at: z.string().min(1),
    /** The part's turn plan, written when the part is first recorded and never changed: the second-pass mode and the planned providers, in slot order. */
    turn_plan: z.strictObject({ second_pass: SecondPass, providers: z.array(ProviderIdSchema).min(1).max(2) }).optional(),
  })
  .refine((e) => e.name === nameFor(e.phase, e.part), { message: "name must be p<phase>-<letter> for this part's phase and letter", path: ["name"] });
export type PartsIndexEntry = z.infer<typeof PartsIndexEntry>;

export const PartsIndex = z
  .strictObject({
    schema_version: z.literal(1),
    osa_run_id: z.uuid(),
    entries: z.array(PartsIndexEntry),
  })
  .superRefine((index, ctx) => {
    const names = new Set<string>();
    const runs = new Set<string>();
    index.entries.forEach((e, i) => {
      if (names.has(e.name)) ctx.addIssue({ code: "custom", message: `part name ${e.name} appears twice`, path: ["entries", i, "name"] });
      if (runs.has(e.phase_run_id)) ctx.addIssue({ code: "custom", message: `phase run id ${e.phase_run_id} is used by two parts`, path: ["entries", i, "phase_run_id"] });
      names.add(e.name);
      runs.add(e.phase_run_id);
    });
  });
export type PartsIndex = z.infer<typeof PartsIndex>;

/** null when the index is absent; throws InternalError when it exists but cannot be read or does not validate (it is then never overwritten). */
export async function readPartsIndex(repoDir: string, osaRunId: string): Promise<PartsIndex | null> {
  const path = partsIndexPath(repoDir, osaRunId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new InternalError(`The parts index ${path} could not be read: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new InternalError(`The parts index ${path} is not valid JSON, so it is not overwritten: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
  const result = PartsIndex.safeParse(parsed);
  if (!result.success) throw new InternalError(`The parts index ${path} does not match its schema, so it is not overwritten: ${z.prettifyError(result.error)}`, { path });
  if (result.data.osa_run_id !== osaRunId) throw new InternalError(`The parts index ${path} belongs to another run, so it is not overwritten.`, { path });
  return result.data;
}

/** Pending writes per absolute index path, so two upserts in this process never interleave. */
const writeChains = new Map<string, Promise<void>>();

async function upsertNow(repoDir: string, osaRunId: string, entry: PartsIndexEntry): Promise<void> {
  const path = partsIndexPath(repoDir, osaRunId);
  const checked = PartsIndexEntry.safeParse(entry);
  if (!checked.success) throw new InternalError(`A part entry for ${path} does not match its schema: ${z.prettifyError(checked.error)}`, { path });
  const current = (await readPartsIndex(repoDir, osaRunId))?.entries ?? [];
  const at = current.findIndex((e) => e.name === checked.data.name);
  const previous = at === -1 ? undefined : current[at];
  const next = checked.data;
  if (previous === undefined && next.state !== "pending") {
    throw new InternalError(`Part ${next.name} is recorded pending first, not ${next.state}; nothing was written to ${path}.`, { path });
  }
  if (previous !== undefined && previous.phase_run_id !== next.phase_run_id) {
    throw new InternalError(`Part ${next.name} keeps the phase run id it was given (${previous.phase_run_id}); nothing was written to ${path}.`, { path });
  }
  if (previous !== undefined && previous.state !== next.state && !PART_STATE_CHANGES[previous.state].includes(next.state)) {
    throw new InternalError(`parts.json cannot move part ${next.name} from ${previous.state} to ${next.state}; nothing was written to ${path}.`, { path });
  }
  if (previous !== undefined && next.turn_plan !== undefined && !isDeepStrictEqual(previous.turn_plan, next.turn_plan)) {
    throw new InternalError(`Part ${next.name} keeps the turn plan it was first recorded with; nothing was written to ${path}.`, { path });
  }
  const kept = previous?.turn_plan !== undefined ? { ...next, turn_plan: previous.turn_plan } : next;
  const entries = at === -1 ? [...current, kept] : current.map((e, i) => (i === at ? kept : e));
  const index: PartsIndex = { schema_version: 1, osa_run_id: osaRunId, entries };
  const valid = PartsIndex.safeParse(index);
  if (!valid.success) throw new InternalError(`The parts index ${path} would not match its schema, so nothing was written: ${z.prettifyError(valid.error)}`, { path });
  try {
    await writeDurably(path, `${JSON.stringify(index, null, 2)}\n`);
  } catch (err) {
    throw new InternalError(`The parts index ${path} could not be written: ${err instanceof Error ? err.message : String(err)}`, { path });
  }
}

/** Inserts or replaces the entry with the same name, then writes durably. Refuses (and writes nothing) when the index is corrupt or the result would break the schema. */
export function upsertPart(repoDir: string, osaRunId: string, entry: PartsIndexEntry): Promise<void> {
  return inOrder(repoDir, osaRunId, () => upsertNow(repoDir, osaRunId, entry));
}

/** Takes one part out of the index, for a part that never started and is made again (`src/osa/unstarted-parts.ts`). A built part is never taken out. */
export function forgetPart(repoDir: string, osaRunId: string, name: string): Promise<void> {
  return inOrder(repoDir, osaRunId, async () => {
    const index = await readPartsIndex(repoDir, osaRunId);
    const entry = index?.entries.find((e) => e.name === name);
    if (index === null || entry === undefined) return;
    if (entry.state === "built") throw new InternalError(`Part ${name} is built, so it stays in the parts index.`, { name });
    await writeDurably(partsIndexPath(repoDir, osaRunId), `${JSON.stringify({ ...index, entries: index.entries.filter((e) => e !== entry) }, null, 2)}\n`);
  });
}

async function inOrder(repoDir: string, osaRunId: string, write: () => Promise<void>): Promise<void> {
  const key = resolve(partsIndexPath(repoDir, osaRunId));
  const previous = writeChains.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(write);
  writeChains.set(key, next);
  try {
    await next;
  } finally {
    if (writeChains.get(key) === next) writeChains.delete(key);
  }
}
