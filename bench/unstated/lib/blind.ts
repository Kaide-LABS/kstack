// Turns a finished spec into the text a judge reads: the same shape for every arm, with nothing left that names one.
import type { BabyPrd } from "../../../src/domain/intake.ts";

export interface DocLine {
  readonly text: string;
  readonly from: "plan" | "spec";
  /** Under a heading that says out of scope, or said to be out of scope on the line itself. */
  readonly out: boolean;
  /** In the list of assumptions that the person is shown. */
  readonly assumption: boolean;
}

/** The judged document. `lines` in order; headings are lines that start with "## ". */
export interface JudgedDocument {
  readonly lines: readonly DocLine[];
}

const OUT = /\b(?:out[- ]of[- ]scope|not in scope|non-goals?|explicitly excluded)\b/i;
/** The two sections OSA itself adds after the draft. Their titles and introductions tell which arm wrote the spec, so both become one plain section. */
const ADDED = /^(?:implications|discussion findings)$/i;
const TELLTALE = [
  /^Second-order consequences found by an independent review/i,
  /^Found when the debaters attacked/i,
  /\bThe debaters tied on\b/i,
];

/** Takes out what names the way a spec was made, and the markdown dress. Pure. */
export function plainLine(line: string): string {
  return line
    .replace(/\s*_\((?:data|security|performance|maintenance|cost|user-impact|P[123])\b[^\n]*\)_\s*$/, "")
    .replace(/\s*\((?:raised by|accepted blocker from) [^)]*\)/gi, "")
    .replace(/\b(?:the )?(?:spec )?(?:debaters?|debate|discussion)\b/gi, "the review")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "RUN")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*[*+]\s+/, "- ")
    .replace(/^\s*S\d+\.\s+/, "- ")
    .replace(/\s+/g, " ")
    .trim();
}

interface Section {
  readonly title: string;
  /** One of the two sections OSA adds, told by its heading as written: plainLine would already have changed it. */
  readonly added: boolean;
  readonly body: string[];
}

function sections(md: string): Section[] {
  const out: Section[] = [{ title: "", added: false, body: [] }];
  let fenced = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    const h = fenced ? null : /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h !== null) out.push({ title: plainLine(h[1] ?? ""), added: ADDED.test((h[1] ?? "").trim()), body: [] });
    else out[out.length - 1]?.body.push(line);
  }
  return out;
}

/**
 * The document a judge reads: the plan the builders also get (in scope, out of scope, criteria, constraints, assumptions), then the project context and the
 * phase spec. The person's own request is left out of it, so a quote can never come from the request. Pure.
 */
export function judgedDocument(plan: BabyPrd, context: string, spec: string): JudgedDocument {
  const lines: DocLine[] = [];
  const add = (from: "plan" | "spec", title: string, body: readonly string[], assumption = false): void => {
    const kept = body.filter((l) => !TELLTALE.some((t) => t.test(l))).map(plainLine).filter((l) => l !== "" && !/^\|?[\s:|-]+\|?$/.test(l));
    if (kept.length === 0) return;
    const out = OUT.test(title);
    if (title !== "") lines.push({ text: `## ${title}`, from, out, assumption: false });
    for (const l of kept) lines.push({ text: l, from, out: out || OUT.test(l), assumption });
  };
  add("plan", "Plan: what is wanted", [...plan.tldr, plan.problem]);
  add("plan", "Plan: in scope", plan.inScope.map((s) => `- ${s}`));
  add("plan", "Plan: out of scope", plan.outOfScope.map((s) => `- ${s}`));
  add("plan", "Plan: acceptance criteria", plan.acceptanceCriteria.map((s, i) => `AC${String(i + 1)}: ${s}`));
  add("plan", "Plan: constraints", plan.constraints.map((s) => `- ${s}`));
  add("plan", "Plan: assumptions", plan.assumptions.map((a) => `- [${a.risk}] ${a.text}`), true);
  const extra: string[] = [];
  const extraOut: string[] = [];
  for (const md of [context, spec]) {
    let inAdded = false;
    for (const s of sections(md)) {
      if (s.added) inAdded = true;
      else if (inAdded && !/^(?:additional acceptance criteria|explicitly out of scope|noted, no action)$/i.test(s.title)) inAdded = false;
      if (!inAdded) add("spec", s.title, s.body, /^spec assumptions$/i.test(s.title));
      else if (/out of scope/i.test(s.title)) extraOut.push(...s.body);
      else extra.push(...s.body);
    }
  }
  add("spec", "Further criteria", extra);
  add("spec", "Further points out of scope", extraOut);
  return { lines };
}

export const documentText = (d: JudgedDocument): string => d.lines.map((l) => (l.text.startsWith("## ") ? `\n${l.text}` : l.text)).join("\n").trim();

/** Lines of a spec that put a question to the person. The spec stage is told never to ask, so this should be 0. Pure. */
export function questionsIn(spec: string): number {
  return sections(spec).reduce((n, s) => n + (/\bopen questions?\b|\bquestions? for\b/i.test(s.title) ? s.body.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+\S/.test(l)).length : s.body.filter((l) => /\?\s*$/.test(l) && /\b(?:do you|would you|should we|shall we|you want|please confirm|ask the (?:user|person|owner))\b/i.test(l)).length), 0);
}
