// What an ACP session must remember to be reopened by a later process: which run it is about and what the person was last shown. One small file per
// session, `<session folder>/.osa/acp/<session-id>.json`, written when the session has something to remember. The run itself is remembered by its own files.

import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { ChosenRoles } from "../osa/chosen-roles.ts";
import { osaDir } from "../util/paths.ts";

export const SessionRecord = z.strictObject({
  schema_version: z.literal(1),
  session_id: z.uuid(),
  updated_at: z.string(),
  /** The run this chat is about, or null after one was dropped. */
  run_id: z.uuid().nullable(),
  plan_sha256: z.string().nullable(),
  /** The code `go` needs for this plan, or null when the plan was not shown whole. */
  plan_code: z.string().nullable().default(null),
  /** When the whole plan had been sent, in ms since 1970; null when it was not. A plain `go` counts only a while after that. */
  plan_shown_at: z.number().nullable().default(null),
  /** The same for the spec at `shown_spec_sha256`, for a plain `approve`. */
  spec_shown_at: z.number().nullable().default(null),
  /** Who does what, as the person said in this chat, for this run (or for the next one, while there is none). */
  chosen_roles: ChosenRoles.default({}),
  /** The roles changed while a spec waited: the build must not use the seats the waiting run was made with. */
  roles_changed: z.boolean().default(false),
  /** The request the plan was made from, so a change can be added to it. */
  request: z.string(),
  files: z.array(z.string()),
  questions: z.array(z.string()),
  /** Every answer given so far: a new plan starts from all of them. */
  answers: z.record(z.string(), z.string()),
  /** The fingerprint of what the person was last shown for approval in this chat (the spec, its summary and its risks): an approval counts for exactly this. */
  shown_spec_sha256: z.string().nullable(),
  /** The spec whose build this chat approved, or null. From then on only this spec is carried on here, and a new plan needs its own code. */
  approved_spec_sha256: z.string().nullable().default(null),
  /** The person rejected the spec, so their next message may be a new request. A run that was only stopped is never left without asking. */
  rejected: z.boolean().default(false),
  /** Whether the chat was told how the run it last started ended. False after a kill in between: then the next message is answered with it first. */
  end_told: z.boolean().default(true),
});
export type SessionRecord = z.infer<typeof SessionRecord>;

export function newSessionRecord(sessionId: string): SessionRecord {
  return { schema_version: 1, session_id: sessionId, updated_at: "", run_id: null, plan_sha256: null, plan_code: null, plan_shown_at: null, spec_shown_at: null, chosen_roles: {}, roles_changed: false, request: "", files: [], questions: [], answers: {}, shown_spec_sha256: null, approved_spec_sha256: null, rejected: false, end_told: true };
}

const pathOf = (dir: string, sessionId: string): string => `${osaDir(dir)}/acp/${sessionId}.json`;

/** The saved session, or null when this folder has none by that id (or its file cannot be read). */
export async function readSessionRecord(dir: string, sessionId: string): Promise<SessionRecord | null> {
  if (!z.uuid().safeParse(sessionId).success) return null;
  try {
    const r = SessionRecord.parse(JSON.parse(await readFile(pathOf(dir, sessionId), "utf8")));
    return r.session_id === sessionId ? r : null;
  } catch {
    return null;
  }
}

export async function writeSessionRecord(dir: string, r: SessionRecord): Promise<void> {
  const path = pathOf(dir, r.session_id);
  await mkdir(dirname(path), { recursive: true });
  await writeDurably(path, `${JSON.stringify({ ...r, updated_at: new Date().toISOString() }, null, 2)}\n`);
}
