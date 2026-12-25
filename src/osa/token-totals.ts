// The run's token total across sessions. A run carried on (plan, spec and build as separate calls, or a resume) starts a new process with a new accountant, so each
// session's estimate is kept in `.osa/runs/<id>/token-totals.json`, keyed by a session id. It is written after every model call and provider process, so a
// killed process loses at most the call in progress, and read at the start of every session: the sum is what `providers.maxRunTokens` has already used.
// Writing the same session twice replaces that session's entry, and a session reads only the entries of OTHER sessions, so nothing counts twice.

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { osaDir } from "../util/paths.ts";
import { TOKEN_CATEGORIES, emptyTally, type Tally } from "./tokens.ts";

const Categories = z.strictObject(Object.fromEntries(TOKEN_CATEGORIES.map((c) => [c, z.number().nonnegative()])) as Record<(typeof TOKEN_CATEGORIES)[number], z.ZodNumber>);

const TokenTotals = z.strictObject({
  schema_version: z.literal(1),
  run_id: z.string().min(1),
  sessions: z.array(z.strictObject({ session_id: z.string().min(1), recorded_at: z.string().min(1), total: z.number().nonnegative(), categories: Categories })),
});
export type TokenTotals = z.infer<typeof TokenTotals>;

export function tokenTotalsPath(repoDir: string, runId: string): string {
  return `${osaDir(repoDir)}/runs/${runId}/token-totals.json`;
}

export interface RunTokenTotal {
  /** The sum over every session, this one included. */
  readonly total: number;
  readonly sessions: number;
  readonly categories: Tally;
  /** Shares of the summed total, rounded to whole percent in the summary. */
  readonly shares: Tally;
  /** This session's own estimate. */
  readonly thisSession: number;
}

/** What the file holds. A missing file (a run from before it existed) is no sessions; one that cannot be read or parsed is `damaged`, never zero. `newer` marks one a later version wrote. */
export type SavedTotals = { readonly kind: "ok"; readonly sessions: TokenTotals["sessions"] } | { readonly kind: "damaged"; readonly reason: string; readonly newer?: true };

/** A later version's file: a higher version number, or this version's shape with fields this one does not know. */
function writtenByNewer(value: unknown): boolean {
  const version = (value as { schema_version?: unknown } | null)?.schema_version;
  if (typeof version === "number" && version > 1) return true;
  const parsed = TokenTotals.safeParse(value);
  return version === 1 && !parsed.success && parsed.error.issues.every((i) => i.code === "unrecognized_keys");
}

export async function readSavedTotals(repoDir: string, runId: string): Promise<SavedTotals> {
  try {
    const value: unknown = JSON.parse(await readFile(tokenTotalsPath(repoDir, runId), "utf8"));
    if (writtenByNewer(value)) return { kind: "damaged", reason: "it was written by a newer version of Harnessify", newer: true };
    const file = TokenTotals.parse(value);
    if (file.run_id !== runId) return { kind: "damaged", reason: `it belongs to run ${file.run_id}` };
    return { kind: "ok", sessions: file.sessions };
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return { kind: "ok", sessions: [] };
    return { kind: "damaged", reason: (err as { code?: unknown }).code === undefined ? "it is not a valid totals file" : String((err as { code?: unknown }).code) };
  }
}

/** The tokens of model replies this run has saved (0 = no model has answered yet), or null when the totals cannot be read. */
export async function savedReplyTokens(repoDir: string, runId: string): Promise<number | null> {
  const saved = await readSavedTotals(repoDir, runId);
  return saved.kind === "ok" ? saved.sessions.reduce((n, s) => n + s.categories.model_output, 0) : null;
}

/** The tokens all these sessions used. */
export function totalOf(sessions: TokenTotals["sessions"]): number {
  return sessions.reduce((n, s) => n + TOKEN_CATEGORIES.reduce((m, c) => m + s.categories[c], 0), 0);
}

export function damagedTotalsMessage(repoDir: string, runId: string, reason: string): string {
  return `The file ${tokenTotalsPath(repoDir, runId)} cannot be read (${reason}), so how many tokens this run has already used is unknown.`;
}

/**
 * Why a session of a run with a cap must not start, or null when it may: the run has already used the cap, or what it used cannot be read (counting that as
 * zero would let the run spend the whole cap again).
 */
export function capRefusal(repoDir: string, runId: string, saved: SavedTotals, cap: number): string | null {
  if (saved.kind === "damaged") {
    if (saved.newer === true) return `${damagedTotalsMessage(repoDir, runId, saved.reason)} Nothing was started. Update Harnessify to that version, or remove providers.maxRunTokens from osa.config.json.`;
    return `${damagedTotalsMessage(repoDir, runId, saved.reason)} Nothing was started. Repair the file, delete it (the earlier sessions then count as zero), or remove providers.maxRunTokens from osa.config.json.`;
  }
  const used = totalOf(saved.sessions);
  if (used < cap) return null;
  return `This run has already used its token cap: about ${String(used)} tokens used, limit ${String(cap)} (providers.maxRunTokens). Nothing was started. To carry on, raise providers.maxRunTokens above ${String(used)} in every config that sets it (yours, ~/.osa/config.json, and the project's: the lower one counts), or remove it, then repeat the step that was just refused.`;
}

/** One session's writer of the run's total. */
export class RunTokenLedger {
  private readonly sessionId: string;
  private earlierSessions: TokenTotals["sessions"];
  private queue: Promise<void> = Promise.resolve();
  private failed = false;
  private readonly repoDir: string;
  private readonly runId: string;
  /** What was in the file when this session started. When it was damaged, this session never writes over it. */
  readonly saved: SavedTotals;

  private constructor(repoDir: string, runId: string, sessionId: string, saved: SavedTotals) {
    this.repoDir = repoDir;
    this.runId = runId;
    this.sessionId = sessionId;
    this.saved = saved;
    this.earlierSessions = saved.kind === "ok" ? saved.sessions : [];
  }

  static async open(repoDir: string, runId: string, sessionId: string = randomUUID()): Promise<RunTokenLedger> {
    const saved = await readSavedTotals(repoDir, runId);
    return new RunTokenLedger(repoDir, runId, sessionId, saved.kind === "ok" ? { kind: "ok", sessions: saved.sessions.filter((s) => s.session_id !== sessionId) } : saved);
  }

  /** Tokens the earlier sessions of this run used. */
  get earlier(): number {
    return totalOf(this.saved.kind === "ok" ? this.saved.sessions : []);
  }

  /** True once a write has failed: the next session may then count less than was used. */
  get writeFailed(): boolean {
    return this.failed;
  }

  private entry(categories: Tally, now: Date): TokenTotals["sessions"][number] {
    const total = TOKEN_CATEGORIES.reduce((n, c) => n + categories[c], 0);
    return { session_id: this.sessionId, recorded_at: now.toISOString(), total, categories: { ...categories } };
  }

  /** Saves this session's estimate so far (temporary file, then rename). Writes run one at a time; never throws. */
  save(categories: Tally, now: Date = new Date()): Promise<void> {
    if (this.saved.kind === "damaged") return this.queue;
    const entry = this.entry(categories, now);
    this.queue = this.queue.then(async () => {
      // Read again, so another process's entry written meanwhile is kept; a file damaged meanwhile is replaced by what this session knew.
      const current = await readSavedTotals(this.repoDir, this.runId);
      if (current.kind === "ok" && current.sessions.length > 0) this.earlierSessions = current.sessions.filter((s) => s.session_id !== this.sessionId);
      try {
        await writeDurably(tokenTotalsPath(this.repoDir, this.runId), `${JSON.stringify({ schema_version: 1, run_id: this.runId, sessions: [...this.earlierSessions, entry] }, null, 2)}\n`);
      } catch {
        this.failed = true;
      }
    });
    return this.queue;
  }

  /** Saves and returns the run's total over all sessions, for the summary. With a damaged file it is this session alone. */
  async record(categories: Tally, now: Date = new Date()): Promise<RunTokenTotal> {
    await this.save(categories, now);
    const mine = this.entry(categories, now);
    const sessions = [...this.earlierSessions, mine];
    const summed = emptyTally();
    for (const s of sessions) for (const c of TOKEN_CATEGORIES) summed[c] += s.categories[c];
    const sum = TOKEN_CATEGORIES.reduce((n, c) => n + summed[c], 0);
    const shares = emptyTally();
    for (const c of TOKEN_CATEGORIES) shares[c] = sum === 0 ? 0 : summed[c] / sum;
    return { total: sum, sessions: sessions.length, categories: summed, shares, thisSession: mine.total };
  }
}

/** Records one session's whole estimate at once and returns the run's total. */
export async function recordSessionTokens(repoDir: string, runId: string, sessionId: string, categories: Tally, now: Date = new Date()): Promise<RunTokenTotal> {
  return (await RunTokenLedger.open(repoDir, runId, sessionId)).record(categories, now);
}
