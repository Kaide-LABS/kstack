// What a person typed, taken out of an ACP prompt, and the small fixed vocabulary KStack answers to at its two stops. Pure except for the file check.
//
// An ACP prompt is a list of content blocks, and a client may add text of its own to it: T3 Code wraps the first message of a session in
// `<..._instructions>...</..._instructions><user_request>...</user_request>` and appends a `<runtime_info>` block. That text is written for a general
// coding agent. It is not the person's request and must never be read as their decision, so it is removed here.
//
// A decision is recognised only when the WHOLE message is one of the phrases below. Anything else is never an approval. An app may hold back a message typed
// before the plan or the spec was shown, so a plain `go` or `approve` counts only when it arrives a while after that text was sent (src/acp/session.ts). A
// code, which those words may still carry, shows the same without waiting. A new plan in a chat that has had a build needs a code.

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
  /** False when the app marked the message as one no person typed: it may ask for a plan, and can never say go, approve or continue. */
  readonly typed: boolean;
}

/** The line T3 Code puts, with an empty line after it, before a message that no person typed: sent through its tools, by another agent or by a scheduled task. */
const NOT_TYPED_MARK = /^\s*\[T3 Code:[^\n]*\bnot (?:from )?the user\b[^\n]*\](?:[ \t\r]*\n|\s*$)/;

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
  let typed = true;
  const unmarked = (text: string): string => {
    let out = text;
    while (NOT_TYPED_MARK.test(out)) {
      typed = false;
      out = out.replace(NOT_TYPED_MARK, "");
    }
    return out;
  };
  for (const b of blocks) {
    if (b.type === "text") {
      // The mark may stand before what the app wraps a message in, or inside it.
      const t = personText(unmarked(b.text));
      const own = t === null ? "" : unmarked(t).trim();
      if (own !== "") texts.push(own);
    } else if (b.type === "resource_link") files.push(await fileInSession(sessionDir, b.uri));
    else if (b.type === "resource") files.push(await fileInSession(sessionDir, b.resource.uri));
    else throw new PromptProblem(`KStack cannot read ${b.type} attachments, so nothing was started. Describe it in words instead.`);
  }
  return { text: texts.join("\n\n"), files: [...new Set(files)], typed };
}

// ---- replies ---------------------------------------------------------------------------------------------------------------------

/** How many characters of the shown spec's fingerprint an approval must repeat. */
export const CODE_LENGTH = 4;

const keyword = (s: string): string => s.trim().toLowerCase().replace(/[.!\s]+$/, "").replace(/\s+/g, " ");

/** Words that may stand before a go-ahead or an approval without changing it. Alone they decide nothing. */
const LEAD = "(?:(?:ok|okay|k|yes|yep|yeah|sure|alright|all right|great|perfect|good|nice|looks good|sounds good|lgtm|thanks|thank you|please|then|now) )*";
/** The words of a short reply, without the punctuation between them. */
const spoken = (s: string): string => s.toLowerCase().replace(/’/g, "'").replace(/[,.!]+/g, " ").trim().replace(/\s+/g, " ");
const REJECT = new Set(["reject", "rejected", "no", "n", "cancel", "decline", "stop"]);
const RISKS = "(?:with|and accept)(?: all| the)? risks";
/** `approve`, `yes, approve`, `approve and build`, each also `with risks`, and each also with the code: `approve 7f3a`. */
const APPROVE = new RegExp(`^${LEAD}approved?(?: it)?(?: and (?:build|start|go))?(?: (${RISKS}))?(?: ([0-9a-f]{${String(CODE_LENGTH)}}))?(?: (${RISKS}))?(?: please)?$`);
const CONTINUE_RISKS = new RegExp(`^continue ${RISKS}$`);
const GO = new RegExp(`^${LEAD}(?:go|go ahead|go on|go for it|start|let's go|lets go|yes|y|continue|do it|proceed)(?: (?:please|now|then|ahead|go|thanks|thank you))*$`);
const GO_CODE = new RegExp(`^${LEAD}(?:go|go ahead|start) ([0-9a-f]{${String(CODE_LENGTH)}})$`);
/** A "yes" and nothing but politeness, which can be the answer to a question as well. */
const BARE_YES = /^(?:(?:ok|okay) )*(?:yes|y)(?: (?:please|thanks|thank you))*$/;
const NEW_CODE = new RegExp(`^new ([0-9a-f]{${String(CODE_LENGTH)}})$`);

/**
 * The debate between AIs before the spec, switched at the plan: `debate`, `no debate`, `debate off`, `skip the debate`, each also with the go-ahead: `go
 * without debate`, `no debate, go`. As with every decision, only when it is the whole message.
 */
const DEBATE = "(?:the |a |any )?debate(?: (?:it|the plan))?";
const DEBATE_ON = `(?:(?:with|hold|have|do|start) ${DEBATE}|${DEBATE}(?: on)?|turn on ${DEBATE}|turn ${DEBATE} on)`;
const DEBATE_OFF = `(?:(?:no|without|skip|drop|don't hold|do not hold) ${DEBATE}|(?:don't|dont|do not) debate(?: (?:it|this|the plan))?|${DEBATE} off|turn off ${DEBATE}|turn ${DEBATE} off)`;
const GO_WORDS = "(?:go|go ahead|start)";
const debateReply = (words: string): RegExp => new RegExp(`^${LEAD}(?:(${GO_WORDS}) (?:and |but )?)?${words}(?: (?:and |then )?(${GO_WORDS}))?(?: (?:please|thanks|thank you|this time))*$`);
const DEBATES = [["on", debateReply(DEBATE_ON)], ["off", debateReply(DEBATE_OFF)]] as const;

/**
 * What people say to be polite, or to say that they have read something, in English and in other widely spoken languages. It decides nothing, so it is never
 * taken as a change that pays for a new plan. Only thanks, praise and "I see" belong here: a word that can ask for something does not.
 */
const POLITE = [
  "(?:(?:that|this|it) )?(?:s |is )?(?:all )?(?:looks?|sounds?|seems?) (?:very |really |all )?(?:good|great|fine|nice|right|ok|okay|perfect)(?: to me)?", "(?:many )?(?:thanks|thank you|thx|ty|cheers)(?: (?:a lot|so much|very much))?(?: for (?:the|this|your) (?:plan|help|work))?",
  "(?:that|this|it) ?(?:s|is) (?:very |really |all )?(?:good|great|fine|nice|right|ok|okay|perfect|correct)", "(?:i )?(?:like|love) (?:it|this|that|the plan)", "(?:very )?(?:good|great|nice|excellent) (?:plan|work|job|idea)", "not bad", "well done",
  "ok|okay|k|kk|okey|alright|all right|all good|very good|good|great|nice|perfect|excellent|awesome|fine|cool|super|lovely|wonderful|sure|yep|yeah|yup|lgtm|agreed|agree|understood|got it|i see|noted|right|correct|hm+",
  "(?:that |this )?works(?: for me)?|do it|please do|please|go ahead|yes|no problem|no thanks|hi|hello",
  // Spanish, Portuguese, French
  "(?:muchas |mil )?gracias|muy bien|(?:está |todo )?bien|vale|de acuerdo|perfecto|genial|excelente|estupendo|me gusta|buen trabajo|se ve bien|entendido", "(?:muito )?obrigad[oa]|muito bom|(?:está |tudo )(?:bem|bom|ótimo)|ótimo|perfeito|gostei|bom trabalho|entendi|valeu", "merci(?: beaucoup| bien)?|d accord|parfait|très bien|c est (?:bon|bien|parfait)|génial|bon travail|ça marche|ça me va|bien reçu",
  // German, Russian, Indonesian
  "(?:vielen |besten |herzlichen )?dank|danke(?: schön| sehr| dir)?|passt(?: so)?|(?:das )?(?:sieht|klingt) (?:sehr )?gut(?: aus)?|(?:sehr |alles )?gut|gute arbeit|alles klar|in ordnung|prima|toll|verstanden|gefällt mir|einverstanden", "(?:большое )?спасибо(?: большое)?|хорошо|отлично|супер|прекрасно|понятно|понял|поняла|согласен|согласна|мне нравится|хорошая работа|ладно", "(?:oke )?terima kasih(?: banyak)?|makasih|bagus(?: sekali)?|baik(?:lah)?|oke|mantap|sempurna|saya suka",
  // Hindi, Bengali, Urdu, Arabic
  "(?:बहुत )?(?:धन्यवाद|शुक्रिया)|(?:बहुत )?(?:अच्छा|बढ़िया|बढ़िया)(?: है)?|ठीक है|dhanyavaad|shukriya", "(?:অনেক )?ধন্যবাদ|(?:খুব )?(?:ভালো|সুন্দর)(?: হয়েছে| হয়েছে)?|ঠিক আছে|দারুণ", "(?:بہت )?شکریہ|(?:بہت )?(?:اچھا|خوب)(?: ہے)?|ٹھیک ہے", "شكرا(?: جزيلا| لك)?|شكرًا|(?:جيد|ممتاز|رائع)(?: جدا)?|حسنا|حسنًا|تمام|موافق",
];
/** Chinese and Japanese are written without spaces between the words. */
const POLITE_UNSPACED = "谢谢你?|多谢|感谢|非常感谢|好的?|很好|不错|太好了|太棒了|完美|没问题|明白了?|知道了|可以|謝謝你?|感謝|沒問題|ありがとう(?:ございます|ございました)?|どうも|いいですね|いいね|素晴らしい(?:です)?|完璧(?:です)?|了解(?:です|しました)?|わかりました|はい|大丈夫です?|良いですね";
const REMARK = new RegExp(`^(?:(?:${POLITE.join("|")})(?: |$)|(?:${POLITE_UNSPACED}) ?)+$`);

/** Whether a whole message is only such words (or only signs, like a thumbs-up). Pure. */
export function isRemark(text: string): boolean {
  const words = text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]|[\ufe0e\ufe0f]/gu, " ").trim().replace(/\s+/g, " ");
  // Nobody is polite for longer; the limit also bounds the work of the pattern.
  return words === "" || (words.length <= 100 && REMARK.test(words));
}

/** Polite words that also answer a question ("Left or right?", "May it store names?"). They count as the answer when one question waits and nothing else is said. */
const SHORT_ANSWER = new Set(["right", "correct", "fine", "sure", "agreed", "agree", "yep", "yeah", "yup"]);

/** What stands for the person's own words in the printed example of a correction. */
export const EXAMPLE_CORRECTION = "<your own words: what should hold instead>";
/** The example sent as it is, or with only its brackets gone: nobody decided anything. */
const isExample = (correction: string): boolean => /^<.*>$/.test(correction) || /^(?:your own words: )?what should hold instead$/i.test(correction.replace(/[<>.]/g, "").trim());

/** The code in `new 7f3a`, which makes a plan of a message KStack did not plan unasked, or null. Pure. */
export function parseNewCode(text: string): string | null {
  return NEW_CODE.exec(keyword(text))?.[1] ?? null;
}

/** Whether a message asks for a spec that cannot be approved to be written again. Pure. */
export const isRewrite = (text: string): boolean => keyword(text) === "rewrite";

export type GateReply =
  /** `code` is null when the message says approve without one. */
  | { readonly kind: "approve"; readonly code: string | null; readonly acceptRisks: boolean; readonly accepted: readonly number[]; readonly corrections: readonly { readonly target: number; readonly correction: string }[] }
  | { readonly kind: "reject" }
  /** The printed example, with a correction nobody filled in. */
  | { readonly kind: "example" }
  | { readonly kind: "unclear" };

/**
 * The decision in a reply at the approval gate. Every line must be understood and exactly one of them must say approve; otherwise it is "unclear". A bare
 * `yes` or `go` is unclear: a spec is approved by the word. Whether the code is the right one, or the message came late enough, is for the caller. Pure.
 */
export function parseGateReply(text: string): GateReply {
  if (REJECT.has(keyword(text))) return { kind: "reject" };
  let approval: { code: string | null; acceptRisks: boolean } | null = null;
  const accepted: number[] = [];
  const corrections: { target: number; correction: string }[] = [];
  for (const line of text.split(/\r?\n/).filter((l) => l.trim() !== "")) {
    const k = keyword(line);
    const approve = APPROVE.exec(spoken(line));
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

/** Whether a message that was not taken as an approval speaks of approving: then it mixes that with something else, and the person is told so. Pure. */
export const speaksOfApproval = (text: string): boolean => /\bapproved?\b/i.test(text);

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
  /** `code` is null for plain words. `bareYes`: the message is just "yes" (or "yes please"), which can also be the answer to a question. */
  | { readonly kind: "go"; readonly code: string | null; readonly bareYes: boolean }
  /** An approval, or `rewrite`, where there is only a plan and no spec yet. */
  | { readonly kind: "too_early" }
  | { readonly kind: "cancel" }
  /** The debate before the spec, on or off for this run; `go`: the message also starts it. */
  | { readonly kind: "debate"; readonly choice: "on" | "off"; readonly go: boolean }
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
  const words = spoken(text);
  const go = GO_CODE.exec(words);
  if (go !== null || GO.test(words)) return { kind: "go", code: go?.[1] ?? null, bareYes: BARE_YES.test(words) };
  if (REJECT.has(k)) return { kind: "cancel" };
  for (const [choice, pattern] of DEBATES) {
    const m = pattern.exec(words);
    if (m !== null) return { kind: "debate", choice, go: m[1] !== undefined || m[2] !== undefined };
  }
  const gate = parseGateReply(text).kind;
  if (gate === "approve" || gate === "example" || parseContinue(text) !== null || isRewrite(text)) return { kind: "too_early" };
  if (isRemark(text) && !(questions.length === 1 && SHORT_ANSWER.has(k))) return { kind: "remark" };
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
