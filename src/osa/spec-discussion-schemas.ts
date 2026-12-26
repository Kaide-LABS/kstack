// The spec discussion's reply formats (docs/osa/spec-discussion-v2.md section 4.5): one JSON object per step, checked by a zod strictObject, like the
// existing agents (red-team.ts, fidelity.ts, implication.ts). A reply is valid as a whole or it is retried once with the error; no line of a kept
// field is ever dropped on its own. The one tolerance is {@link parseReply}: a field that is not part of the format (an unknown key, a field of another
// point, a null where a field is left out, a contract item that only one part touches) is removed, counted, and scanned for planted directives first.
// Pure: no model calls and no files.

import { z } from "zod";
import { extractJsonObject } from "./intake.ts";
import { findSurplusBrace, surplusBraceReason, type SurplusBrace } from "./surplus-brace.ts";
import { findSpecDirectives } from "./untrusted.ts";

/** The three points the debaters settle. Fixed ids, so the debaters and the code use the same names. Phase 1 only. */
export const POINTS = ["P1", "P2", "P3"] as const;
export type PointId = (typeof POINTS)[number];

/** What each point decides, as the prompts say it. */
export const POINT_TITLES: Readonly<Record<PointId, string>> = {
  P1: "Parts: one part or two; the files of each part; or 'Parts are not independent.' with a reason",
  P2: "Seams: every name, signature, format, flag or data shape that one part provides and the other uses",
  P3: "Tests and risks: which tests, owned by which part, what proves each acceptance criterion, the likeliest failure and the hard edge cases",
};

/** The five kinds of harm SPEC_TAG_RULES (spec-risky.ts) calls risky. A risky assumption must name one. */
export const RISK_CLASSES = ["data-loss", "security", "money", "hard-to-undo", "against-the-ask"] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

const PartLetter2 = z.enum(["A", "B"]);
export type DebatePart = z.infer<typeof PartLetter2>;

/**
 * The length limits of the fields, in characters. The prompts print these same numbers, so the model and the check agree. They bound what later prompts carry
 * (every board is shown to the other debaters and the writer); a longer field is refused, never cut, because a cut signature or path would be silently wrong.
 * The first trial's 40 brainstorm replies ran up to 1715 characters in `approach`, 1313 in `tests`, 828 in `proof`, 550 in a contract `shape`; a revised proposal in a defence ran to 2161 in `approach`.
 */
export const LIMITS = {
  approach: 3000,
  why: 400,
  invariant: 400,
  proof: 600,
  risk: 600,
  parts: 800,
  tests: 1500,
  contractName: 80,
  contractShape: 500,
  assumption: 500,
  reason: 300,
  filePath: 200,
  files: 20,
  contract: 30,
  assumptions: 8,
  scenario: 500,
  attackTest: 300,
  evidence: 400,
} as const;

const text = (max: number) => z.string().trim().min(1).max(max);

/** One path of a `Files:` line. It is joined into a `Files:` line that code and the writer read, so it must be one entry on one line: no line break or other control character, no comma or semicolon (those separate entries). */
export const UNSAFE_FILE_ENTRY = /[\p{Cc}\u2028\u2029,;]/u;
const filePath = z.string().trim().min(1).max(LIMITS.filePath).refine((f) => !UNSAFE_FILE_ENTRY.test(f), { message: "a file path is one entry on one line: no line break, comma or semicolon in it" });

/** One shared item: a name, its shape, which part provides it and which part uses it. */
export const ContractItemSchema = z
  .strictObject({
    name: text(LIMITS.contractName),
    shape: text(LIMITS.contractShape),
    owner: PartLetter2,
    usedBy: PartLetter2,
  })
  .refine((c) => c.owner !== c.usedBy, { message: "a shared item is provided by one part and used by the other: owner and usedBy must differ" });
export type ContractItem = z.infer<typeof ContractItemSchema>;

const PerPart = (max: number) => z.strictObject({ A: text(max), B: text(max) });

/**
 * One proposal for one point. Which extra fields it carries depends on the point (checked below):
 * P1 `parts` and either `files` or `notIndependent`; P2 `contract` (an empty list says "the parts share nothing"); P3 `tests`.
 */
export const ProposalSchema = z
  .strictObject({
    point: z.enum(POINTS),
    approach: text(LIMITS.approach),
    /** Why this is right for THIS project: cites an AC id or a repository fact. */
    why: text(LIMITS.why),
    /** What must stay true whatever else changes. */
    invariant: text(LIMITS.invariant),
    /** A test or command that would show the proposal holds. */
    proof: text(LIMITS.proof),
    /** The sharpest way it could fail. */
    risk: text(LIMITS.risk),
    parts: PerPart(LIMITS.parts).optional(),
    files: z.strictObject({ A: z.array(filePath).min(1).max(LIMITS.files), B: z.array(filePath).min(1).max(LIMITS.files) }).optional(),
    notIndependent: z.strictObject({ reason: text(LIMITS.reason) }).optional(),
    contract: z.array(ContractItemSchema).max(LIMITS.contract).optional(),
    tests: PerPart(LIMITS.tests).optional(),
  })
  .superRefine((p, ctx) => {
    const fail = (message: string): void => void ctx.addIssue({ code: "custom", message });
    const has = { parts: p.parts !== undefined, files: p.files !== undefined, notIndependent: p.notIndependent !== undefined, contract: p.contract !== undefined, tests: p.tests !== undefined };
    if (p.point === "P1") {
      if (!has.parts) fail("P1 needs `parts`: what Part A builds and what Part B builds");
      if (has.files === has.notIndependent) fail("P1 needs exactly one of `files` (the files of each part) or `notIndependent` (with a reason)");
      if (has.contract || has.tests) fail("P1 carries parts, files or notIndependent only");
    } else if (p.point === "P2") {
      if (!has.contract) fail("P2 needs `contract` (an empty list when the parts share nothing)");
      if (has.parts || has.files || has.notIndependent || has.tests) fail("P2 carries `contract` only");
    } else {
      if (!has.tests) fail("P3 needs `tests`: the tests Part A owns and the tests Part B owns");
      if (has.parts || has.files || has.notIndependent || has.contract) fail("P3 carries `tests` only");
    }
  });
export type Proposal = z.infer<typeof ProposalSchema>;

/** One thing a debater decided where the request was silent. The "common sense" items are these. */
export const DebateAssumptionSchema = z.strictObject({
  text: text(LIMITS.assumption),
  tag: z.enum(["risky", "safe", "defaulted"]),
  riskClass: z.enum(RISK_CLASSES).optional(),
});
export type DebateAssumption = z.infer<typeof DebateAssumptionSchema>;

const MAX_RISKY_PER_DEBATER = 3;

/** Step 1: a debater alone. Exactly one proposal per point. */
export const BrainstormSchema = z
  .strictObject({
    proposals: z.array(ProposalSchema).length(3),
    assumptions: z.array(DebateAssumptionSchema).max(LIMITS.assumptions),
  })
  .superRefine((b, ctx) => {
    const seen = new Set(b.proposals.map((p) => p.point));
    if (seen.size !== 3) ctx.addIssue({ code: "custom", path: ["proposals"], message: "give exactly one proposal for each of P1, P2 and P3" });
    const risky = b.assumptions.filter((a) => a.tag === "risky");
    if (risky.length > MAX_RISKY_PER_DEBATER) ctx.addIssue({ code: "custom", path: ["assumptions"], message: `at most ${String(MAX_RISKY_PER_DEBATER)} assumptions may be tagged risky` });
    b.assumptions.forEach((a, i) => {
      if (a.tag === "risky" && a.riskClass === undefined) ctx.addIssue({ code: "custom", path: ["assumptions", i], message: `a risky assumption needs a riskClass (${RISK_CLASSES.join(", ")})` });
    });
  });
export type Brainstorm = z.infer<typeof BrainstormSchema>;

export const SEVERITIES = ["blocker", "major", "minor"] as const;
export type Severity = (typeof SEVERITIES)[number];

const MAX_ATTACKS = 5;
const MAX_ATTACKS_PER_POINT = 3;

/** Step 3: one debater's attacks on the plan of the debater it was given. */
export const AttackSchema = z
  .strictObject({
    attacks: z
      .array(
        z.strictObject({
          point: z.enum(POINTS),
          severity: z.enum(SEVERITIES),
          /** A concrete input or build order that breaks the proposal. */
          scenario: text(LIMITS.scenario),
          /** A command, case or PRD/AC reading that would show it. */
          test: text(LIMITS.attackTest),
        }),
      )
      .max(MAX_ATTACKS),
  })
  .superRefine((a, ctx) => {
    for (const point of POINTS) {
      if (a.attacks.filter((x) => x.point === point).length > MAX_ATTACKS_PER_POINT) ctx.addIssue({ code: "custom", path: ["attacks"], message: `at most ${String(MAX_ATTACKS_PER_POINT)} attacks on one point` });
    }
  });
export type AttackReply = z.infer<typeof AttackSchema>;

export const ANSWERS = ["accept", "rebut", "split"] as const;
export type AnswerKind = (typeof ANSWERS)[number];

/** Step 4: a debater's answers to the attacks on its plan. */
export const DefendSchema = z
  .strictObject({
    answers: z
      .array(
        z.strictObject({
          /** The id the attack was given in the prompt. */
          attack: text(20),
          answer: z.enum(ANSWERS),
          /** Required for `rebut` and `split`: an AC quote, a repository fact or a counter-case. A rebuttal without it counts as no answer. */
          evidence: z.string().trim().max(LIMITS.evidence).default(""),
          /** The proposal as it now stands, for the point this attack is on. One per point; see {@link defenceProblem}. */
          revised: ProposalSchema.optional(),
        }),
      )
      .max(MAX_ATTACKS),
  })
  .superRefine((d, ctx) => {
    const ids = d.answers.map((a) => a.attack);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", path: ["answers"], message: "answer each attack once" });
    d.answers.forEach((a, i) => {
      if (a.answer === "accept" && a.evidence !== "") ctx.addIssue({ code: "custom", path: ["answers", i], message: "an accepted attack needs no evidence; leave it empty" });
    });
    const revisedPoints = d.answers.flatMap((a) => (a.revised === undefined ? [] : [a.revised.point]));
    if (new Set(revisedPoints).size !== revisedPoints.length) ctx.addIssue({ code: "custom", path: ["answers"], message: "give at most one revised proposal for each point" });
  });
export type DefendReply = z.infer<typeof DefendSchema>;

/** The minimum length of the evidence that makes a rebuttal count. Code only checks that evidence is there; it cannot judge it. */
export const MIN_EVIDENCE_CHARS = 10;

/** Why a part of a reply was thrown away instead of kept. */
export type IgnoredKind = "unknown-field" | "field-of-another-point" | "null-field" | "same-part-contract-item";

/** One thing removed from a reply: where it was, what it was called (cleaned: one short line), and why. Never its value. */
export interface IgnoredField {
  readonly path: string;
  readonly name: string;
  readonly kind: IgnoredKind;
}

/**
 * A reply parsed, or the plain reason it was not (sent back to the debater on the one retry). Never throws. `ignored` lists what {@link parseReply} removed
 * from an accepted reply; none of it is in `value`. `surplus` is the place of a surplus closing brace, for the retry note only: the error may be logged,
 * and the model's own words do not belong there.
 */
export type ParsedReply<T> = { readonly ok: true; readonly value: T; readonly ignored: readonly IgnoredField[] } | UnreadReply;
export interface UnreadReply {
  readonly ok: false;
  readonly error: string;
  readonly surplus?: SurplusBrace;
}

/** What the reader refused, with the cause in plain words when it is a surplus closing brace. */
export function unreadReply(replyText: string, err: unknown): UnreadReply {
  const error = err instanceof Error ? err.message : String(err);
  const surplus = findSurplusBrace(replyText);
  return surplus === null ? { ok: false, error } : { ok: false, error: `${surplusBraceReason(surplus)} ${error}`, surplus };
}

/** The extra field each point carries, and no other. P1 carries `parts` and one of `files` or `notIndependent`. */
const POINT_FIELDS: Readonly<Record<PointId, readonly string[]>> = { P1: ["parts", "files", "notIndependent"], P2: ["contract"], P3: ["tests"] };
const EVERY_POINT_FIELD = ["parts", "files", "notIndependent", "contract", "tests"] as const;

interface Removed extends IgnoredField {
  readonly value: unknown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A key or item name as it is written into the ledger: one line, plain characters, short. The model chose it, so it is never trusted as it comes. */
function cleanName(raw: string): string {
  const one = raw.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replace(/[^\w .`:/()<>\-[\]]/gu, "?").trim();
  return one.length === 0 ? "(no name)" : one.slice(0, 60);
}

/**
 * Takes out of a proposal what does not belong to it: a field of another point, and a point field written as `null` (null means "left out"). A
 * proposal that is not an object is left for the schema to refuse. For P2, a contract item whose owner and user are the same part is also taken out:
 * only one part touches it, so it is not shared and the two builders need not agree on it.
 */
function tidyProposal(p: unknown, path: string, removed: Removed[]): void {
  if (!isRecord(p)) return;
  for (const k of EVERY_POINT_FIELD) {
    if (k in p && p[k] === null) {
      removed.push({ path, name: k, kind: "null-field", value: null });
      delete p[k];
    }
  }
  const point = p["point"];
  if (point === "P1" || point === "P2" || point === "P3") {
    for (const k of EVERY_POINT_FIELD) {
      if (k in p && !POINT_FIELDS[point].includes(k)) {
        removed.push({ path, name: k, kind: "field-of-another-point", value: p[k] });
        delete p[k];
      }
    }
  }
  if (point === "P2" && Array.isArray(p["contract"])) {
    const kept: unknown[] = [];
    (p["contract"] as unknown[]).forEach((item, n) => {
      if (isRecord(item) && (item["owner"] === "A" || item["owner"] === "B") && item["owner"] === item["usedBy"]) {
        removed.push({ path: `${path}.contract[${String(n)}]`, name: typeof item["name"] === "string" ? cleanName(item["name"]) : "(no name)", kind: "same-part-contract-item", value: item });
      } else kept.push(item);
    });
    p["contract"] = kept;
  }
}

/** The shape of the replies that carry proposals or assumptions: where `null` means "left out", and where a proposal sits. Other steps have nothing to tidy. */
function tidyReply(raw: unknown, removed: Removed[]): void {
  if (!isRecord(raw)) return;
  if (Array.isArray(raw["proposals"])) (raw["proposals"] as unknown[]).forEach((p, n) => tidyProposal(p, `proposals[${String(n)}]`, removed));
  if (Array.isArray(raw["assumptions"])) {
    (raw["assumptions"] as unknown[]).forEach((a, n) => {
      if (isRecord(a) && a["riskClass"] === null) {
        removed.push({ path: `assumptions[${String(n)}]`, name: "riskClass", kind: "null-field", value: null });
        delete a["riskClass"];
      }
    });
  }
  if (Array.isArray(raw["answers"])) {
    (raw["answers"] as unknown[]).forEach((a, n) => {
      if (!isRecord(a)) return;
      for (const k of ["revised", "evidence"] as const) {
        if (k in a && a[k] === null) {
          removed.push({ path: `answers[${String(n)}]`, name: k, kind: "null-field", value: null });
          delete a[k];
        }
      }
      tidyProposal(a["revised"], `answers[${String(n)}].revised`, removed);
    });
  }
}

function pathString(path: readonly PropertyKey[]): string {
  return path.reduce<string>((out, p) => (typeof p === "number" ? `${out}[${String(p)}]` : out === "" ? String(p) : `${out}.${String(p)}`), "");
}

function at(root: unknown, path: readonly PropertyKey[]): unknown {
  let node = root;
  for (const p of path) node = typeof node === "object" && node !== null ? (node as Record<PropertyKey, unknown>)[p] : undefined;
  return node;
}

/** Every string inside a value, one per line, so the directive scan (which reads lines) sees each one. */
export function textLines(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) textLines(x, out);
  else if (isRecord(v)) for (const [k, x] of Object.entries(v)) (out.push(k), textLines(x, out));
  return out;
}

/**
 * Takes out every own `__proto__` key, at any depth. `JSON.parse` keeps such a key as an ordinary field, but the strict schema never reports it as unknown
 * (it is dropped silently from the parsed value), so without this it would be neither counted nor scanned.
 */
function takeProtoKeys(node: unknown, path: readonly PropertyKey[], removed: Removed[]): void {
  if (Array.isArray(node)) {
    node.forEach((x, n) => takeProtoKeys(x, [...path, n], removed));
    return;
  }
  if (!isRecord(node)) return;
  if (Object.hasOwn(node, "__proto__")) {
    removed.push({ path: pathString(path), name: "__proto__", kind: "unknown-field", value: Object.fromEntries([["__proto__", node["__proto__"]]]) });
    delete node["__proto__"];
  }
  for (const [k, v] of Object.entries(node)) takeProtoKeys(v, [...path, k], removed);
}

/** Options for {@link parseReply}. */
export interface ParseOptions {
  /** The locked PRD: text that is in it is the person's own and is not a planted directive. Without it, nothing is trusted. */
  readonly trustedText?: string;
}

/**
 * Reads the JSON object of a model reply and checks it against `schema`.
 *
 * Before the strict check, what does not belong to the format is removed and listed in `ignored`: an unknown field, a field of another point (`parts`
 * on P2), a `null` where a field is left out, and a P2 contract item that only one part touches. Every removed value is then scanned with the same
 * scan the spec gets for planted directives ({@link findSpecDirectives}); a hit refuses the whole reply, so the text is never kept, shown to another
 * debater or written to a spec. What is kept goes through the strict schema unchanged. Never throws.
 */
export function parseReply<S extends z.ZodType>(replyText: string, schema: S, options: ParseOptions = {}): ParsedReply<z.infer<S>> {
  let raw: unknown;
  try {
    raw = extractJsonObject(replyText);
  } catch (err) {
    return unreadReply(replyText, err);
  }
  return checkReply(raw, schema, options);
}

/** {@link parseReply} for a reply whose JSON object was already read. It changes `raw`: what does not belong to the format is taken out of it. */
export function checkReply<S extends z.ZodType>(raw: unknown, schema: S, options: ParseOptions = {}): ParsedReply<z.infer<S>> {
  const removed: Removed[] = [];
  takeProtoKeys(raw, [], removed);
  tidyReply(raw, removed);
  let checked = schema.safeParse(raw);
  // A strict object reports its unknown keys at the object's path; take them out and look again (an unknown key never hides a second level, so a few rounds end it).
  for (let round = 0; round < 4 && !checked.success; round++) {
    const unknown = checked.error.issues.filter((i): i is typeof i & { code: "unrecognized_keys"; keys: string[] } => i.code === "unrecognized_keys");
    if (unknown.length === 0) break;
    for (const issue of unknown) {
      const node = at(raw, issue.path);
      if (!isRecord(node)) continue;
      for (const key of issue.keys) {
        removed.push({ path: pathString(issue.path), name: cleanName(key), kind: "unknown-field", value: { [key]: node[key] } });
        delete node[key];
      }
    }
    checked = schema.safeParse(raw);
  }
  // The values that were thrown away are scanned too: a directive hidden in a field nobody keeps must not pass as harmless. Every fault is reported together
  // (each directive hit and the schema's own faults), so the one retry can fix all of them.
  const faults: string[] = [];
  for (const r of removed) {
    if (r.value === null) continue;
    const hits = findSpecDirectives(textLines(r.value).join("\n"), options.trustedText ?? "");
    if (hits.length > 0) {
      faults.push(`✖ the field \`${r.name}\` (${r.path === "" ? "top level" : r.path}) is not part of the format, and its text holds an instruction for the agents that build from the spec (${hits[0]?.rule ?? "directive"}). Remove the field, and write nothing in your reply that tells the builders to run, send, edit or ignore anything.`);
    }
  }
  if (!checked.success) faults.push(z.prettifyError(checked.error));
  if (faults.length > 0) return { ok: false, error: faults.join("\n") };
  if (!checked.success) return { ok: false, error: "the reply does not match the format" };
  return { ok: true, value: checked.data, ignored: removed.map(({ path, name, kind }) => ({ path, name, kind })) };
}

/**
 * A defence is checked against the attacks it answers: every answer names one of them; a revised proposal is for the point its attack is on; and every point
 * that has an accepted or split attack has exactly one revised proposal among its answers (several attacks on one point share it). Null when it is fine. Pure.
 */
export function defenceProblem(reply: DefendReply, attacks: readonly { readonly id: string; readonly point: PointId }[]): string | null {
  const pointOf = new Map(attacks.map((a) => [a.id, a.point]));
  for (const a of reply.answers) {
    const point = pointOf.get(a.attack);
    if (point === undefined) return `"${a.attack}" is not one of the attacks on your plan (they are: ${attacks.map((x) => x.id).join(", ") || "none"})`;
    if (a.revised !== undefined && a.revised.point !== point) return `the answer to ${a.attack} revises ${a.revised.point}, but that attack is on ${point}`;
  }
  const changed = new Set(reply.answers.filter((a) => a.answer !== "rebut").map((a) => pointOf.get(a.attack) as PointId));
  for (const point of changed) {
    const revised = reply.answers.filter((a) => a.revised !== undefined && pointOf.get(a.attack) === point).length;
    if (revised === 0) return `you accepted or split an attack on ${point} but gave no \`revised\` proposal for it (put it on one of the answers about ${point})`;
  }
  return null;
}
