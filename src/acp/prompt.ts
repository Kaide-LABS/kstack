// What a person typed, taken out of an ACP prompt, and the small fixed vocabulary KStack answers to at its two stops. Pure except for the file check.
//
// An ACP prompt is a list of content blocks, and a client may add text of its own to it: T3 Code wraps the first message of a session in
// `<..._instructions>...</..._instructions><user_request>...</user_request>` and appends a `<runtime_info>` block. That text is written for a general
// coding agent. It is not the person's request and must never be read as their decision, so it is removed here.
//
// A decision is recognised only when the WHOLE message is one of the phrases below. Anything else is never an approval. An approval must also repeat the
// code shown with the spec, so words typed before the spec existed (an app may queue messages) can never approve it. `go` for a plan, and a new plan in a
// chat that has had a build, need a code for the same reason.

import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ContentBlock } from "@agentclientprotocol/sdk";

/** A problem with a prompt that the person can fix; its message is shown to them. */
export class PromptProblem extends Error {}

export interface ParsedPrompt {
  /** The person's own words. */
  readonly text: string;
  /** Files the client attached by link: session-relative, forward slashes, each checked to be a real file inside the session folder. */
  readonly files: readonly string[];
}

const ENVELOPE = /^<([a-z0-9_]*instructions)>[\s\S]*?<\/\1>\s*<user_request>([\s\S]*)<\/user_request>\s*$/;

/** The person's text in one text block, or null when the whole block was added by the client. Pure. */
export function personText(block: string): string | null {
  const t = block.trim();
  const wrapped = ENVELOPE.exec(t);
  if (wrapped !== null) return (wrapped[2] as string).trim();
  if (t.startsWith("<runtime_info>") && t.includes("</runtime_info>")) return null;
  if (/^<(external_[^\s>]+)[^>]*>[\s\S]*<\/\1>$/.test(t)) return null;
  return t;
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * The session-relative path of a file a client named, after symbolic links are resolved on both sides. Refuses anything that is not a regular file inside
 * the session folder; the refusal does not say whether a file outside exists.
 */
export async function fileInSession(sessionDir: string, uriOrPath: string): Promise<string> {
  let path: string;
  try {
    path = uriOrPath.startsWith("file:") ? fileURLToPath(uriOrPath) : uriOrPath;
  } catch {
    throw new PromptProblem("An attached file has an address KStack cannot read, so nothing was started.");
  }
  if (!uriOrPath.startsWith("file:") && /^[a-z][a-z0-9+.-]+:/i.test(uriOrPath)) throw new PromptProblem("Only files inside this session's folder can be attached; a web link was attached instead. Nothing was started.");
  const outside = new PromptProblem("An attached file is not a file inside this session's folder, so nothing was started. Copy it into the folder and attach it again.");
  if (path.includes("\0")) throw outside;
  let real: string;
  let root: string;
  try {
    root = await realpath(sessionDir);
    real = await realpath(resolve(root, path));
    if (!isInside(root, real) || !(await stat(real)).isFile()) throw outside;
  } catch {
    throw outside;
  }
  return relative(root, real).split(sep).join("/");
}

/** Reads a prompt. Throws {@link PromptProblem} for content KStack does not take. */
export async function parsePrompt(blocks: readonly ContentBlock[], sessionDir: string): Promise<ParsedPrompt> {
  const texts: string[] = [];
  const files: string[] = [];
  for (const b of blocks) {
    if (b.type === "text") {
      const t = personText(b.text);
      if (t !== null && t !== "") texts.push(t);
    } else if (b.type === "resource_link") files.push(await fileInSession(sessionDir, b.uri));
    else if (b.type === "resource") files.push(await fileInSession(sessionDir, b.resource.uri));
    else throw new PromptProblem(`KStack cannot read ${b.type} attachments, so nothing was started. Describe it in words instead.`);
  }
  return { text: texts.join("\n\n"), files: [...new Set(files)] };
}

// ---- replies ---------------------------------------------------------------------------------------------------------------------

/** How many characters of the shown spec's fingerprint an approval must repeat. */
export const CODE_LENGTH = 4;

const keyword = (s: string): string => s.trim().toLowerCase().replace(/[.!\s]+$/, "").replace(/\s+/g, " ");

const REJECT = new Set(["reject", "rejected", "no", "n", "cancel", "decline", "stop"]);
const RISKS = "(?:with|and accept)(?: all| the)? risks";
/** `approve 7f3a`, `approve 7f3a with risks`, `approve with risks 7f3a`. The code may be missing: that is recognised, so it can be answered, and never enough. */
const APPROVE = new RegExp(`^approved?(?: and build)?(?: (${RISKS}))?(?: ([0-9a-f]{${String(CODE_LENGTH)}}))?(?: (${RISKS}))?$`);
const CONTINUE_RISKS = new RegExp(`^continue ${RISKS}$`);
const GO = new Set(["go", "go ahead", "yes", "y", "continue", "start"]);
const GO_CODE = new RegExp(`^(?:go|go ahead|start) ([0-9a-f]{${String(CODE_LENGTH)}})$`);
const NEW_CODE = new RegExp(`^new ([0-9a-f]{${String(CODE_LENGTH)}})$`);

/** What people say to be polite, or to say that they have read something. It decides nothing, so it is never taken as a change that pays for a new plan. */
const REMARK = new RegExp(`^(?:(?:${["(?:that |this |it )?(?:all )?(?:looks?|sounds?|seems?) (?:very |really |all )?(?:good|great|fine|nice|right|ok|okay)(?: to me)?", "(?:many )?(?:thanks|thank you|thx|ty)(?: (?:a lot|so much|very much))?", "ok|okay|k|kk|okey|alright|all right|all good|very good|good|great|nice|perfect|excellent|awesome|fine|cool|super|lovely|wonderful|sure|yep|yeah|yup|lgtm|agreed|agree|understood|got it|i see|noted|right|correct|hm+", "(?:that |this )?works(?: for me)?|do it|please do|please|go ahead|yes|no problem|no thanks|well done|good job|hi|hello"].join("|")})(?: |$))+$`);

/** Whether a whole message is only such words (or only signs, like a thumbs-up). Pure. */
export function isRemark(text: string): boolean {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").trim().replace(/\s+/g, " ");
  return words === "" || REMARK.test(words);
}

/** What stands for the person's own words in the printed example of a correction. */
export const EXAMPLE_CORRECTION = "<your own words: what should hold instead>";
/** The example sent as it is, or with only its brackets gone: nobody decided anything. */
const isExample = (correction: string): boolean => /^<.*>$/.test(correction) || /^(?:your own words: )?what should hold instead$/i.test(correction.replace(/[<>.]/g, "").trim());

/** The code in `new 7f3a`, which makes a plan of a message KStack did not plan unasked, or null. Pure. */
export function parseNewCode(text: string): string | null {
  return NEW_CODE.exec(keyword(text))?.[1] ?? null;
}

export type GateReply =
  /** `code` is null when the message says approve without one: that is not an approval. */
  | { readonly kind: "approve"; readonly code: string | null; readonly acceptRisks: boolean; readonly accepted: readonly number[]; readonly corrections: readonly { readonly target: number; readonly correction: string }[] }
  | { readonly kind: "reject" }
  /** The printed example, with a correction nobody filled in. */
  | { readonly kind: "example" }
  | { readonly kind: "unclear" };

/**
 * The decision in a reply at the approval gate. Every line must be understood and exactly one of them must say approve; otherwise it is "unclear". A bare
 * `yes` is unclear: an app may have held it back since before the spec existed. Whether the code is the right one is for the caller to check. Pure.
 */
export function parseGateReply(text: string): GateReply {
  if (REJECT.has(keyword(text))) return { kind: "reject" };
  let approval: { code: string | null; acceptRisks: boolean } | null = null;
  const accepted: number[] = [];
  const corrections: { target: number; correction: string }[] = [];
  for (const line of text.split(/\r?\n/).filter((l) => l.trim() !== "")) {
    const k = keyword(line);
    const approve = APPROVE.exec(k);
    const accept = /^accept (\d+(?:(?:\s*,\s*|\s+)(?:and )?\d+)*)$/.exec(k);
    const correct = /^\s*correct\s+(\d+)\s*[:-]\s*(\S.*)$/i.exec(line);
    if (approve !== null) {
      if (approval !== null) return { kind: "unclear" };
      approval = { code: approve[2] ?? null, acceptRisks: approve[1] !== undefined || approve[3] !== undefined };
    } else if (accept !== null) accepted.push(...((accept[1] as string).match(/\d+/g) ?? []).map(Number));
    else if (correct !== null) corrections.push({ target: Number(correct[1]), correction: (correct[2] as string).trim() });
    else return { kind: "unclear" };
  }
  if (corrections.some((c) => isExample(c.correction))) return { kind: "example" };
  return approval !== null ? { kind: "approve", ...approval, accepted, corrections } : { kind: "unclear" };
}

/** `continue`, `continue with risks`, or null. Pure. */
export function parseContinue(text: string): { readonly acceptRisks: boolean } | null {
  const k = keyword(text);
  if (k === "continue") return { acceptRisks: false };
  return CONTINUE_RISKS.test(k) ? { acceptRisks: true } : null;
}

/** Whether a whole message is one of the short replies, and so never a request of its own. Pure. */
export function isReplyWord(text: string): boolean {
  return !["change", "remark"].includes(parsePlanReply(text, []).kind);
}

export type PlanReply =
  /** `code` is null for a bare `go` or `yes`: an app may have held it back since before the plan existed, so it starts nothing. */
  | { readonly kind: "go"; readonly code: string | null }
  /** An approval, where there is only a plan and no spec yet. */
  | { readonly kind: "too_early" }
  | { readonly kind: "cancel" }
  /** "ok", "thanks", "looks good": see {@link isRemark}. */
  | { readonly kind: "remark" }
  | { readonly kind: "answers"; readonly answers: Readonly<Record<string, string>> }
  | { readonly kind: "change"; readonly text: string };

/**
 * The reply to a plan: start, drop it, answers to its questions (`1: ...`, `2: ...`, or the whole text when there is one question), or a change to it. An
 * unanswered question keeps its suggested answer. Pure.
 */
export function parsePlanReply(text: string, questions: readonly string[]): PlanReply {
  const k = keyword(text);
  const go = GO_CODE.exec(k);
  if (go !== null || GO.has(k)) return { kind: "go", code: go?.[1] ?? null };
  if (REJECT.has(k)) return { kind: "cancel" };
  const gate = parseGateReply(text).kind;
  if (gate === "approve" || gate === "example" || parseContinue(text) !== null) return { kind: "too_early" };
  if (isRemark(text)) return { kind: "remark" };
  const answers: Record<string, string> = {};
  let current: string | null = null;
  for (const line of text.split(/\r?\n/).filter((l) => l.trim() !== "")) {
    const m = /^\s*(\d+)\s*[:.)-]\s*(\S.*)$/.exec(line);
    const question = m === null ? undefined : questions[Number(m[1]) - 1];
    if (m !== null && question !== undefined) {
      current = question;
      answers[question] = (m[2] as string).trim();
    } else if (current !== null) answers[current] = `${answers[current] as string}\n${line.trim()}`;
    else if (questions.length === 1) return { kind: "answers", answers: { [questions[0] as string]: text.trim() } };
    else return { kind: "change", text: text.trim() };
  }
  return Object.keys(answers).length > 0 ? { kind: "answers", answers } : { kind: "change", text: text.trim() };
}
