// Says why a refused model reply was refused when the cause is one closing brace too many (`{"answers":[{"a":{...}}},{...}]}`): the brace ends the object
// early, and "more than one JSON value" does not tell the model that. This only explains. The reader (`extractJsonObject` in intake.ts) stays strict, and
// nothing here repairs a reply or hands a repaired one on. Pure.

import { redactText } from "../util/redact.ts";
import { detectInjection, scrubUntrusted } from "./untrusted.ts";

/** Characters quoted before the brace (with it) and after it. The quote is never longer, whatever the reply holds. */
export const QUOTED_BEFORE = 80;
export const QUOTED_AFTER = 60;
/** Text on both sides of the brace that is looked through for an instruction: more than is quoted, so that one is also known by a part of it. */
const SCREENED = 200;
/** More surplus braces than this are not explained: the reply is broken in some other way. */
const MAX_SURPLUS = 5;

/** A reply that is one valid JSON object once `count` surplus closing braces are left out. */
export interface SurplusBrace {
  readonly count: number;
  /** The text up to and including the first surplus brace, and the text after it: short, each on one line, redacted. */
  readonly before: string;
  readonly after: string;
}

/** Index of the first `}` that closes nothing it may close: an array is still open, or the outermost object closed before the text ended. -1 without one. */
function firstSurplus(json: string): number {
  const open: string[] = [];
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i] as string;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") open.push(c);
    else if (c === "}") {
      if (open.pop() !== "{") return i;
      if (open.length === 0) return i === json.length - 1 ? -1 : i;
    } else if (c === "]" && open.pop() !== "[") return -1;
  }
  return -1;
}

const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** On one line, and without what a person cannot see. Half a character left at an end by the cut goes too. */
const flat = (s: string): string => scrubUntrusted(s).text.replace(/[\s\p{Cc}]+/gu, " ").replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
/** The same text with its JSON escapes read, as the model may read it. */
const unescaped = (s: string): string => s.replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))).replace(/\\[nrtbf]/g, " ").replace(/\\(.)/g, "$1");
/** Only the brackets and commas: what is left to show when the words may not be shown. */
const bracketsOnly = (s: string): string => s.replace(/[^{}[\],]+/g, "\u2026");

/**
 * The surplus closing brace of a reply the reader refused, or null when that is not (or not the only) fault. It is only named when leaving the surplus
 * braces out makes the reply one valid JSON object, so a missing bracket or a second answer is never called a surplus brace.
 */
export function findSurplusBrace(reply: string): SurplusBrace | null {
  const json = reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1);
  if (!json.startsWith("{")) return null;
  let rest = json;
  let first = -1;
  let count = 0;
  while (!isJson(rest)) {
    const at = firstSurplus(rest);
    if (at === -1 || ++count > MAX_SURPLUS) return null;
    if (first === -1) first = at;
    rest = rest.slice(0, at) + rest.slice(at + 1);
  }
  if (first === -1) return null;
  // Redacted before it is cut: half a key is no longer known as one.
  const [left, right] = [redactText(json.slice(0, first)), redactText(json.slice(first + 1))];
  const screened = flat(`${left.slice(-SCREENED)}}${right.slice(0, SCREENED)}`);
  const clean = [screened, unescaped(screened)].every((s) => detectInjection(s).length === 0);
  const show = clean ? flat : (s: string): string => bracketsOnly(flat(s));
  return { count, before: `${show(left.slice(1 - QUOTED_BEFORE)).trimStart()}}`, after: show(right.slice(0, QUOTED_AFTER)).trimEnd() };
}

/** The cause in plain words, to stand before the reader's own error. It quotes nothing, so it may also go into the ledger. */
export function surplusBraceReason(s: SurplusBrace): string {
  return s.count === 1
    ? "One surplus closing brace } in the middle of the reply ended the object early, so what came after it was no longer part of it. Leave that one brace out."
    : `${String(s.count)} surplus closing braces } in the middle of the reply: the first of them ended the object early, so what came after it was no longer part of it. Leave them out.`;
}
