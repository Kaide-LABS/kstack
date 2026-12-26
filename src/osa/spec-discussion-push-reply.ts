// What a pushed debater's brainstorm reply carries beyond today's format, and the comparison of the debaters' moves (docs/osa/spec-discussion-v2.md
// section 5). The push may never cost a debater: today's format decides whether the reply is usable, and a fault in what the push adds (or a missing
// invariant or proof) is asked for once more and then only drops the push fields. Pure: no model calls, no files. The push's words are not here.

import { z } from "zod";
import { extractJsonObject } from "./intake.ts";
import { findSpecDirectives } from "./untrusted.ts";
import { BrainstormSchema, POINTS, checkReply, textLines, type Brainstorm, type IgnoredField, type ParseOptions, type PointId } from "./spec-discussion-schemas.ts";

export const PUSH_AXES = ["binding-time", "representation", "initiative", "remove-seam", "borrowed", "none"] as const;
export type PushAxis = (typeof PUSH_AXES)[number];

export const PUSH_LIMITS = { default: 300, banned: 400, move: 400, floor: 400, firstCheck: 300 } as const;

const text = (max: number) => z.string().trim().min(1).max(max);

export const PushFieldsSchema = z.strictObject({
  default: text(PUSH_LIMITS.default),
  banned: text(PUSH_LIMITS.banned),
  axis: z.enum(PUSH_AXES),
  move: text(PUSH_LIMITS.move),
  floor: text(PUSH_LIMITS.floor),
  firstCheck: text(PUSH_LIMITS.firstCheck),
});
export type PushFields = z.infer<typeof PushFieldsSchema>;
const PUSH_KEYS = Object.keys(PushFieldsSchema.shape);
const PushByPoint = z.strictObject({ P1: PushFieldsSchema, P2: PushFieldsSchema, P3: PushFieldsSchema });

/** A pushed debater's kept reply: the plan in today's format, and either the push fields by point or why they were dropped. */
export type PushedBrainstorm = Brainstorm & { readonly push: Readonly<Record<PointId, PushFields>> | null; readonly pushDropped?: string };

/** What an invariant or proof that a pushed debater never gave reads as. It names no command, so it counts as no proof when a point is settled. */
export const NOT_GIVEN = "(none given)";

interface Accepted {
  readonly value: PushedBrainstorm;
  readonly ignored: readonly IgnoredField[];
}

/** Like `ParsedReply`, with what may be used instead when the retry brings nothing better: the plan without its push fields. */
export type ParsedPush = ({ readonly ok: true } & Accepted) | { readonly ok: false; readonly error: string; readonly fallback?: Accepted };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const blank = (v: unknown): boolean => v === undefined || v === null || (typeof v === "string" && v.trim() === "");

/** Reads a pushed debater's brainstorm reply. A planted directive in a push field refuses the reply, as one in any field that is thrown away does. Never throws. */
export function parsePushedBrainstorm(replyText: string, options: ParseOptions = {}): ParsedPush {
  let raw: unknown;
  try {
    raw = extractJsonObject(replyText);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const proposals: unknown[] = isRecord(raw) && Array.isArray(raw["proposals"]) ? (raw["proposals"] as unknown[]) : [];
  const taken = proposals.map((p) => {
    const out: Record<string, unknown> = {};
    if (!isRecord(p)) return out;
    for (const k of PUSH_KEYS) {
      if (!Object.hasOwn(p, k)) continue;
      out[k] = p[k];
      delete p[k];
    }
    return out;
  });
  const holdsDirective = findSpecDirectives(textLines(taken).join("\n"), options.trustedText ?? "");
  // checkReply changes what it is given, so each look gets its own copy.
  const main = checkReply(structuredClone(raw), BrainstormSchema, options);
  if (holdsDirective.length > 0) {
    const fault = `✖ one of the fields ${PUSH_KEYS.join(", ")} holds an instruction for the agents that build from the spec (${holdsDirective[0]?.rule ?? "directive"}). Write nothing in your reply that tells the builders to run, send, edit or ignore anything.`;
    return { ok: false, error: main.ok ? fault : `${fault}\n${main.error}` };
  }

  const push: Partial<Record<PointId, PushFields>> = {};
  const faults: string[] = [];
  proposals.forEach((p, n) => {
    const fields = PushFieldsSchema.safeParse(taken[n]);
    const point = isRecord(p) ? POINTS.find((x) => x === p["point"]) : undefined;
    if (!fields.success) faults.push(...fields.error.issues.map((i) => `✖ ${i.message}\n  → at proposals[${String(n)}].${i.path.join(".")}`));
    else if (point !== undefined) push[point] = fields.data;
  });
  const complete = PushByPoint.safeParse(push);
  if (main.ok && faults.length === 0 && complete.success) return { ok: true, value: { ...main.value, push: complete.data }, ignored: main.ignored };

  const error = [...(main.ok ? [] : [main.error]), ...faults].join("\n");
  let plain = main;
  if (!plain.ok) {
    // The only faults of today's format that the push forgives: an invariant or a proof that is not there.
    const filled = structuredClone(raw);
    for (const p of isRecord(filled) && Array.isArray(filled["proposals"]) ? (filled["proposals"] as unknown[]) : []) {
      if (!isRecord(p)) continue;
      for (const k of ["invariant", "proof"]) if (blank(p[k])) p[k] = NOT_GIVEN;
    }
    plain = checkReply(filled, BrainstormSchema, options);
  }
  if (!plain.ok) return { ok: false, error };
  return { ok: false, error, fallback: { value: { ...plain.value, push: null, pushDropped: error }, ignored: plain.ignored } };
}

/** A pushed debater's stored reply, read back; null when it is not one. */
export function storedPushedBrainstorm(stored: unknown): PushedBrainstorm | null {
  if (!isRecord(stored)) return null;
  const { push, pushDropped, ...rest } = stored;
  const plan = BrainstormSchema.safeParse(rest);
  if (!plan.success) return null;
  if (push === null) return { ...plan.data, push: null, pushDropped: typeof pushDropped === "string" ? pushDropped : "" };
  const fields = PushByPoint.safeParse(push);
  return fields.success ? { ...plan.data, push: fields.data } : null;
}

export interface PointMoves {
  /** The axis each debater's main move is on. */
  readonly axes: Readonly<Record<string, PushAxis>>;
  /** Axes that more than one debater landed on: an escape they share is a new obvious answer. "none" is not an escape and is not listed here. */
  readonly shared: readonly { readonly axis: PushAxis; readonly debaters: readonly string[] }[];
  /** The debaters who said the plain design wins. */
  readonly plain: readonly string[];
}

/** The comparison of the debaters' main moves, point by point. Pure. */
export function compareMoves(debaters: readonly { readonly debater: string; readonly push: Readonly<Record<PointId, PushFields>> }[]): Record<PointId, PointMoves> {
  const at = (point: PointId): PointMoves => {
    const axes = Object.fromEntries(debaters.map((d) => [d.debater, d.push[point].axis]));
    const on = (axis: PushAxis): string[] => debaters.filter((d) => d.push[point].axis === axis).map((d) => d.debater);
    return { axes, shared: PUSH_AXES.filter((a) => a !== "none" && on(a).length > 1).map((axis) => ({ axis, debaters: on(axis) })), plain: on("none") };
  };
  return { P1: at("P1"), P2: at("P2"), P3: at("P3") };
}
