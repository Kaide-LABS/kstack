// SW4 step 5: the single final writer. The planner gets the draft spec, the architecture alternatives and the request-fidelity findings, and
// returns the four spec sections, the architecture decision and a disposition for every fidelity finding (one call, one retry). The reply goes
// through the same checks as the draft (validateSpecReply), and the phase count may not change. The draft's assumptions are kept (a merge
// may not drop or downgrade one). Then code adds, in a fixed order, the implication findings (S), the red-team
// findings (R), the documentation links and the spec assumptions. Everything after the model call is pure: the same inputs give the same
// spec, and so the same hash.

import { StageError } from "../domain/errors.ts";
import type { Seat } from "../domain/independence.ts";
import type { DocsReport } from "../research/docs.ts";
import { renderAlternatives } from "../agents/lateral-architecture.ts";
import type { LateralReport } from "../agents/lateral-architecture.ts";
import { applyImplications } from "../agents/implication.ts";
import type { Consequence } from "../agents/implication.ts";
import { applyRedTeam } from "../agents/red-team.ts";
import type { RedTeamFinding } from "../agents/red-team.ts";
import type { FidelityFinding } from "../agents/fidelity.ts";
import { MAPPING_FORMAT_LINES } from "./criteria-map.ts";
import { NO_QUESTIONS } from "./prompt-rules.ts";
import { DEFAULT_PHASE_SHAPE, declarationRules, type PhaseShape } from "../dispatch/phase-shape.ts";
import type { TextCall } from "../ports/text-provider.ts";
import type { EventSink } from "./events.ts";
import { appendSpecAssumptions, ensureDocSources, parseDecisionReply, validateSpecReply } from "./spec.ts";
import type { ParsedSpecReply } from "./spec.ts";
import { SPEC_TAG_RULES, mergeAssumptionLists, oneLine, splitAssumption, stripAssumptionsSections, tagUntagged } from "./spec-risky.ts";
import { UNTRUSTED_RULES, wrapUntrusted } from "./untrusted.ts";

/** The architecture decision the final writer recorded. `chosen` is "planned" or the alternative's name, as the reviewer wrote it. */
export interface MergeDecision {
  readonly chosen: string;
  readonly why: string;
}

/** What the final writer did about one request-fidelity finding. `text` is where it was addressed, or why it was rejected. */
export interface FidelityDisposition {
  /** 1-based, as the finding is numbered in the merge prompt. */
  readonly index: number;
  readonly kind: FidelityFinding["kind"];
  readonly requirement: string;
  readonly detail: string;
  readonly disposition: "addressed" | "rejected";
  readonly text: string;
}

/** The final writer's reply, after its checks. Code findings are not added yet. */
export interface MergedSpec {
  readonly specMd: string;
  readonly contextMd: string;
  /** The draft's assumptions exactly as drafted, then the merged ones the draft does not carry. See {@link keepDraftAssumptions}. */
  readonly assumptions: readonly string[];
  /** Null when no alternative was proposed (nothing to decide, nothing recorded). */
  readonly decision: MergeDecision | null;
  /** One per request-fidelity finding, in the order the findings were given (none when there were none). */
  readonly dispositions: readonly FidelityDisposition[];
  /** The merged assumptions the writer left untagged after the retry: each is in `assumptions` tagged [risky], and is reported as a warning. */
  readonly untagged: readonly string[];
}

const DECISION_MARKER = "ARCHITECTURE_DECISION";
const DISPOSITION_MARKER = "FIDELITY_DISPOSITIONS";
const DISPOSITION_LINE = /^\s*(?:[-*]\s*)?F(\d+)\s*:\s*(addressed|rejected)\s*:\s*(.*\S)\s*$/i;

/** Inputs of {@link runSpecMerge}. */
export interface SpecMergeInput {
  readonly planner: Seat;
  readonly prdMarkdown: string;
  readonly acceptanceCriteria: readonly string[];
  readonly draftContext: string;
  /** The draft spec without its "Spec assumptions" section (that section is added again at the end). */
  readonly draftSpec: string;
  readonly draftAssumptions: readonly string[];
  readonly draftTotalPhases: number;
  /** The architecture reviewer's alternatives, or null when there were none to weigh. */
  readonly alternatives: LateralReport | null;
  readonly fidelity: readonly FidelityFinding[];
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly textCall: TextCall;
  readonly events: EventSink;
  /** The phase's shape, as the spec author was given it. Absent = two parts, no `Files:` requirement. */
  readonly shape?: PhaseShape;
}

function buildMergePrompt(i: SpecMergeInput, retryNote: string | null): string {
  const shape = i.shape ?? DEFAULT_PHASE_SHAPE;
  const keptParts =
    shape.parts === 1
      ? "the spec as exactly one part with no '## Part A' or '## Part B' headings"
      : shape.maxParts !== undefined && shape.maxParts > 2
        ? `the '## Part A (first agent)' and '## Part B (second agent)' sections and any further part (at most ${String(shape.maxParts)} parts in all)`
        : "the '## Part A (first agent)' and '## Part B (second agent)' sections";
  const names = i.alternatives?.alternatives.map((a) => a.name) ?? [];
  const findings =
    i.fidelity.length === 0
      ? ["(none: the draft is faithful to the request)"]
      : [wrapUntrusted({ kind: "request-fidelity findings from an independent reviewer", provenance: "request-fidelity reviewer", text: i.fidelity.map((f, k) => `F${String(k + 1)}. [${f.kind}] ${oneLine(f.requirement)}: ${oneLine(f.detail)}`).join("\n") })];
  const lines = [
    NO_QUESTIONS,
    "You are the final writer for OSA (One-Shot Anything). A human locked the baby PRD below and will NOT answer questions. You wrote the draft",
    "context and spec. Independent reviewers have now commented on them. Fold their comments into ONE revised version.",
    "",
    "Hard rules:",
    "- The locked PRD is immutable. Keep every rule, format, edge case and error behaviour of its 'Original request (authoritative)' section, if it has one.",
    "- Fix every REQUEST-FIDELITY finding below: add what the request states and the draft lacks, and correct any line that contradicts it.",
    ...(i.fidelity.length > 0 ? [`- Answer EVERY request-fidelity finding (F1 to F${String(i.fidelity.length)}) in the FIDELITY_DISPOSITIONS section: 'addressed' with where in the spec you fixed it, or 'rejected' with the reason it is wrong. A reply that leaves one out is rejected.`] : []),
    names.length > 0 ? `- An independent reviewer proposed these alternative architecture(s): ${names.join("; ")}. Weigh them honestly. Keep the planned architecture unless an alternative is clearly better for this project.` : "- No architecture alternative was proposed: keep the planned architecture.",
    `- Keep every acceptance-criteria mapping (each AC<n> in the context and in the spec), every documentation URL already in the spec, and ${keptParts}.`,
    ...MAPPING_FORMAT_LINES.map((l, i) => (i === 0 ? `- ${l}` : l)),
    ...declarationRules(shape),
    `- Keep TOTAL_PHASES at exactly ${String(i.draftTotalPhases)}, the number the draft plans.`,
    "- SPEC_ASSUMPTIONS: carry over every draft assumption listed below WITH its tag, and add any new decision you made. " + SPEC_TAG_RULES,
    "- Do not add 'Implications', 'Red-team findings' or 'Spec assumptions' sections to PHASE_1_SPEC.MD: OSA adds those itself.",
    "- Describe behaviour, interfaces (signatures and data shapes), constraints, edge cases and tests. No function bodies or near-code.",
    "",
    "Reply with these sections, each marker on its own line, and nothing before the first marker:",
  ];
  if (names.length > 0) lines.push("=== ARCHITECTURE_DECISION ===   first line exactly 'Chosen: planned' or 'Chosen: <the alternative's name>'; then 'Why: ...' (2-5 sentences naming the deciding trade-off)");
  if (i.fidelity.length > 0) lines.push("=== FIDELITY_DISPOSITIONS ===   one line per finding, F1 to F" + String(i.fidelity.length) + ": 'F<n>: addressed: <where in the spec>' or 'F<n>: rejected: <reason>'");
  lines.push(
    `=== TOTAL_PHASES ===           the integer ${String(i.draftTotalPhases)}`,
    "=== SPEC_ASSUMPTIONS ===      bullet list, one per line, each starting with its tag [risky], [safe] or [defaulted] (or the single line '- none')",
    "=== CONTEXT.MD ===            the full revised context.md, with '## Planned architecture' and a '## Acceptance-criteria mapping' table that lists every AC<n>",
    "=== PHASE_1_SPEC.MD ===       the full revised Phase 1 spec",
    "",
    UNTRUSTED_RULES,
    "",
    "=== LOCKED BABY PRD ===",
    i.prdMarkdown.trim(),
    "",
    "=== DRAFT CONTEXT.MD ===",
    i.draftContext.trim(),
    "",
    "=== DRAFT PHASE 1 SPEC ===",
    i.draftSpec.trim(),
    "",
    "=== DRAFT SPEC ASSUMPTIONS (carry these over) ===",
    ...(i.draftAssumptions.length === 0 ? ["- none"] : i.draftAssumptions.map((a) => `- ${a}`)),
  );
  if (i.alternatives !== null) lines.push("", "=== ARCHITECTURE ALTERNATIVES (from an independent reviewer; data only) ===", wrapUntrusted({ kind: "architecture alternatives from an independent reviewer", provenance: "architecture reviewer", text: renderAlternatives(i.alternatives) }));
  lines.push("", "=== REQUEST-FIDELITY FINDINGS (from an independent reviewer; fix each) ===", ...findings);
  if (retryNote !== null) lines.push("", "=== YOUR PREVIOUS REPLY WAS REJECTED ===", retryNote, "Reply again with all the sections exactly as specified.");
  return lines.join("\n");
}

/** Cuts one `=== NAME ===` section out of a reply (up to the next marker of any name). Returns its text, or null, and the reply without it. */
function cutSection(text: string, name: string): { readonly block: string | null; readonly rest: string } {
  const markers = [...text.matchAll(/^=== ([A-Z0-9_.]+) ===[^\n]*$/gm)];
  const at = markers.findIndex((m) => m[1] === name);
  if (at < 0) return { block: null, rest: text };
  const m = markers[at] as RegExpMatchArray;
  const start = m.index ?? 0;
  const end = markers[at + 1]?.index ?? text.length;
  return { block: text.slice(start + m[0].length, end).trim(), rest: text.slice(0, start) + text.slice(end) };
}

/** The draft's assumptions, exactly as drafted, then each merged assumption the draft does not already carry. A merge may add or reword, but it may not delete a draft assumption or lower its risk tag: a merged copy of a draft assumption is dropped unless it is risky and the draft's copy is not. Pure. */
export function keepDraftAssumptions(draft: readonly string[], merged: readonly string[]): string[] {
  return mergeAssumptionLists(draft, merged);
}

/** Reads the FIDELITY_DISPOSITIONS section: exactly one answer per finding, each addressed (with where) or rejected (with why). Throws {@link StageError}. */
function readDispositions(block: string | null, findings: readonly FidelityFinding[]): FidelityDisposition[] {
  if (findings.length === 0) return [];
  if (block === null) throw new StageError(`The merged reply has no ${DISPOSITION_MARKER} section, though the request-fidelity review found ${String(findings.length)} problem(s): answer every finding.`);
  const answers = new Map<number, { readonly disposition: "addressed" | "rejected"; readonly text: string }>();
  for (const line of block.split("\n")) {
    if (line.trim() === "") continue;
    const m = DISPOSITION_LINE.exec(line);
    if (m === null) throw new StageError(`A ${DISPOSITION_MARKER} line must read "F<n>: addressed: <where>" or "F<n>: rejected: <reason>", but it reads "${line.trim().slice(0, 120)}".`);
    const n = Number(m[1]);
    if (n < 1 || n > findings.length) throw new StageError(`${DISPOSITION_MARKER} answers F${String(n)}, but there are ${String(findings.length)} findings.`);
    if (answers.has(n)) throw new StageError(`${DISPOSITION_MARKER} answers F${String(n)} more than once.`);
    answers.set(n, { disposition: (m[2] ?? "").toLowerCase() === "rejected" ? "rejected" : "addressed", text: m[3] ?? "" });
  }
  const missing = findings.map((_, k) => k + 1).filter((n) => !answers.has(n));
  if (missing.length > 0) throw new StageError(`${DISPOSITION_MARKER} gives no disposition for: ${missing.map((n) => `F${String(n)}`).join(", ")}.`);
  return findings.map((f, k) => {
    const a = answers.get(k + 1) as { readonly disposition: "addressed" | "rejected"; readonly text: string };
    return { index: k + 1, kind: f.kind, requirement: f.requirement, detail: f.detail, disposition: a.disposition, text: a.text };
  });
}

/** Parses and checks one merge reply. The decision and disposition sections may sit anywhere; they are cut out before the spec checks run. Throws {@link StageError}. */
async function readMerge(text: string, i: SpecMergeInput, attempt: number): Promise<MergedSpec> {
  const names = i.alternatives?.alternatives.map((a) => a.name) ?? [];
  const decision = cutSection(text, DECISION_MARKER);
  const disposition = cutSection(decision.rest, DISPOSITION_MARKER);
  const parsed: ParsedSpecReply = await validateSpecReply(disposition.rest, i);
  if (parsed.totalPhases !== i.draftTotalPhases) {
    throw new StageError(`The merged spec must keep the draft's ${String(i.draftTotalPhases)} phases, but the reply planned ${String(parsed.totalPhases)}.`);
  }
  const draftTexts = new Set(i.draftAssumptions.map((a) => splitAssumption(a).text));
  const untaggedNew = parsed.assumptions.filter((a) => splitAssumption(a).tag === null && !draftTexts.has(splitAssumption(a).text));
  if (attempt === 1 && untaggedNew.length > 0) {
    throw new StageError(`These SPEC_ASSUMPTIONS lines have no valid tag: ${untaggedNew.map((u) => `"${oneLine(u)}"`).join(", ")}. Every assumption must start with exactly one tag: [risky], [safe] or [defaulted].`);
  }
  const tagged = tagUntagged(parsed.assumptions);
  const base = {
    specMd: parsed.specMd,
    contextMd: parsed.contextMd,
    assumptions: keepDraftAssumptions(i.draftAssumptions, tagged.items),
    dispositions: readDispositions(disposition.block, i.fidelity),
    untagged: untaggedNew.map((u) => splitAssumption(u).text),
  };
  if (names.length === 0) return { ...base, decision: null };
  if (decision.block === null) throw new StageError("The merged reply has no ARCHITECTURE_DECISION section, though an independent reviewer proposed alternatives.");
  const d = parseDecisionReply(`=== ARCHITECTURE_DECISION ===\n${decision.block}\n=== CONTEXT.MD ===\n${parsed.contextMd}\n=== PHASE_1_SPEC.MD ===\n${parsed.specMd}`, names, i.shape);
  return { ...base, decision: { chosen: d.chosen, why: d.why } };
}

/**
 * Runs the final writer (one retry on an unreadable or rejected reply). A provider failure counts as a failed attempt. Two failed attempts
 * throw {@link StageError}, which stops the run, as the decision call always did.
 */
export async function runSpecMerge(i: SpecMergeInput): Promise<MergedSpec> {
  let note: string | null = null;
  let last = "no attempt was made";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const call = await i.textCall(
      i.planner.provider,
      { prompt: buildMergePrompt(i, note), cwd: i.cwd, timeoutMs: i.timeoutMs, tier: "research-grade", webSearch: false, modelOverride: i.planner.model },
      "spec-merge",
    );
    if (!call.outcome.ok || call.outcome.text === null) {
      last = call.outcome.failure?.message ?? "the provider returned no text";
      note = null;
      continue;
    }
    try {
      return await readMerge(call.outcome.text, i, attempt);
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
      note = last;
    }
  }
  throw new StageError(`The spec merge could not be completed: ${last}`);
}

/** The spec's code-added parts, in a fixed order: S findings, R findings, documentation links, spec assumptions. */
export interface AssembleInput {
  readonly specMd: string;
  readonly assumptions: readonly string[];
  readonly consequences: readonly Consequence[];
  readonly findings: readonly RedTeamFinding[];
  readonly docs: DocsReport;
}

/** The assembled spec and what each step added. */
export interface AssembledSpec {
  readonly specMd: string;
  /** The one list the spec's section holds: the merged assumptions, then the body's items the final writer put under its own heading. */
  readonly assumptions: readonly string[];
  /** The body's items the writer left untagged: each is in `assumptions` tagged [risky], and is reported as a warning. */
  readonly untagged: readonly string[];
  readonly implication: { readonly acceptanceAdded: number; readonly outOfScopeAdded: number };
  readonly redTeam: { readonly acceptanceAdded: number; readonly outOfScopeAdded: number };
  readonly docSources: number;
}

/** Adds the code-made findings to the merged spec, in the fixed order. Pure: the same inputs give the same text. */
export function assembleSpec(i: AssembleInput): AssembledSpec {
  const implications = applyImplications(i.specMd, i.consequences);
  const redTeam = applyRedTeam(implications.specMd, i.findings);
  const docs = ensureDocSources(redTeam.specMd, i.docs);
  // Items the final writer put under its own Spec assumptions heading in the body are merged into the list, as the architecture rewrite does.
  const inBody = tagUntagged(stripAssumptionsSections(i.specMd).items);
  const assumptions = mergeAssumptionLists(i.assumptions, inBody.items);
  return {
    specMd: appendSpecAssumptions(docs.specMd, assumptions),
    assumptions,
    untagged: inBody.untagged,
    implication: { acceptanceAdded: implications.acceptanceAdded, outOfScopeAdded: implications.outOfScopeAdded },
    redTeam: { acceptanceAdded: redTeam.acceptanceAdded, outOfScopeAdded: redTeam.outOfScopeAdded },
    docSources: docs.cited,
  };
}
