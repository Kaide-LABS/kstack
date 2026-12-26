// One-shot intake (OSA_DIRECTIVE.md WS2.1): a single prompt in, a tagged TL;DR + baby PRD out. Never asks
// the operator anything -- missing information is *inferred* and recorded as a tagged assumption. The
// model call goes through the injected {@link TextCall}, so tests run with a fake and production uses the
// providers' own CLIs (BYOA, no API key handled here).

import { isDeepStrictEqual } from "node:util";
import { braceExtents, holdsAnswer, JsonScanner } from "./json-scan.ts";
import { neutralizeInstructions, wrapUntrusted } from "./untrusted.ts";
import { z } from "zod";
import { IntakeError } from "../domain/errors.ts";
import { ACCEPTANCE_CRITERIA_MAX, BabyPrdSchema, ProcessAssessmentSchema, REQUEST_MAX_CHARS, RESEARCH_MODULES, TaskGradeReplySchema, clampOversizePlanStrings, requestCutMarker } from "../domain/intake.ts";
import type { BabyPrd, PlanClamp, ProcessAssessment, TaskGradeReply } from "../domain/intake.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { limitNote, limitResearch } from "../research/limit.ts";
import { applyRiskBackstop } from "./baby-prd.ts";
import type { EventSink } from "./events.ts";

/** A file the operator handed to intake (`--file`). */
export interface IntakeFile {
  readonly path: string;
  readonly content: string;
}

/** What intake works from. */
export interface IntakeInput {
  readonly prompt: string;
  /** For a chat, which says itself who does what: the plan must not speak of it. */
  readonly noModelTalk?: boolean;
  readonly files: readonly IntakeFile[];
  /** Project memory block (WS8), or `null`. */
  readonly memory: string | null;
  /** The most research runs, free items and documentation targets together (`research.maxItems`). */
  readonly maxItems: number;
  /** `intake.quoteStatedRules` (default false): ask for, verify and append the person's stated rules as acceptance criteria. */
  readonly quoteStatedRules?: boolean;
  /** Ask, in the same call, for a grade of the task (`taskGrade`). Absent or false: the prompt is byte for byte what it was before the grade existed. */
  readonly askGrade?: boolean;
  /** Answers to recommended questions, keyed by the question text. When present, appended as clarifications. */
  readonly answers?: Readonly<Record<string, string>>;
  /** False when this is a second intake over the same request (after the person answered the recommended questions): the `request_cut` event was already emitted by the first. Default true. */
  readonly announceCut?: boolean;
}

/** Collaborators of {@link runIntake}. */
export interface IntakeDeps {
  readonly textCall: TextCall;
  readonly provider: ProviderId;
  /** The model for the call; `null`/absent = the provider's default. */
  readonly model?: string | null;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly events: EventSink;
}

/** Hard cap on one file's inlined content, so a huge attachment cannot blow the prompt. */
const MAX_FILE_CHARS = 40_000;

const URL_RE = /\bhttps?:\/\/[^\s)>\]"']+/g;

/** The distinct URLs in `text`, in first-seen order. */
export function extractLinks(text: string): string[] {
  return [...new Set(text.match(URL_RE) ?? [])];
}

const PROCESS_ASSESSMENT_LINE = `  "processAssessment": { "level": "light | full", "smallSize": true | false, "easyToReverse": true | false, "riskyAreas": ["string"], "declaredPaths": ["repo-relative glob of every file the work will touch"], "reason": "one short sentence" },
`;

const TASK_GRADE_LINE = `  "taskGrade": { "reason": "one short sentence", "separateParts": 0, "unknowns": 0, "outsideServices": 0, "code": "new | existing", "grade": "small | medium | large" },
`;

const STATED_REQUIREMENTS_LINE = `  "statedRequirements": ["a sentence or clause COPIED WORD FOR WORD from THE PERSON'S PROMPT that states a rule, format, number, name, option, edge case or error behaviour -- never a paraphrase; [] if the prompt states none"],
`;

/** The JSON shape shown to the model; the `statedRequirements` field only when `intake.quoteStatedRules` is on, `taskGrade` only when a grade is asked for. */
function schemaDescription(quoteStatedRules: boolean, askGrade: boolean): string {
  const shape = SCHEMA_DESCRIPTION.replace(STATED_REQUIREMENTS_LINE, quoteStatedRules ? STATED_REQUIREMENTS_LINE : "");
  return askGrade ? shape.replace(PROCESS_ASSESSMENT_LINE, `${PROCESS_ASSESSMENT_LINE}${TASK_GRADE_LINE}`) : shape;
}

const SCHEMA_DESCRIPTION = `{
  "tldr": ["3 to 5 short plain-language lines: what will be built and how the person will know it works"],
  "problem": "string",
  "users": "string -- who it is for",
  "inScope": ["string"],
  "outOfScope": ["string"],
  "acceptanceCriteria": ["falsifiable, checkable statements; each can be answered yes/no by running or inspecting the result"],
  "constraints": ["stack, deadlines, data rules"],
  "scope": "narrow | broad -- 'broad' when the prompt is vague/open-ended (e.g. 'build the next Instagram'), 'narrow' when it is specific enough to build from",
  "recommendedQuestions": [{ "question": "a short question whose answer would most change the build", "default": "your single best-guess answer, used as-is if the person does not answer" }],
  "researchPlan": {
    "topic": "string",
    "timeRange": "e.g. last 3 years",
    "items": [{ "slug": "kebab-case", "title": "string", "question": "what must be learned for the build", "modules": [${RESEARCH_MODULES.map((m) => `"${m}"`).join(" | ")}] }],
    "docsTargets": ["every library, framework, API or service named or clearly implied -- NAMES ONLY, no URLs; each gets its official docs read; the ones the build depends on most FIRST"],
    "academicQueries": ["search strings for papers; [] if academic literature is not relevant"],
    "priorArtQueries": ["search strings for public repositories with reference implementations; [] if none"]
  },
${STATED_REQUIREMENTS_LINE}${PROCESS_ASSESSMENT_LINE}  "assumptions": [{ "text": "string", "risk": "safe | risky", "riskyArea": true | false }]
}`;

/** Builds the intake prompt. Pure. */
export function buildIntakePrompt(input: IntakeInput, retryNote: string | null = null): string {
  const links = extractLinks([input.prompt, ...input.files.map((f) => f.content)].join("\n"));
  const lines: string[] = [
    "You are the intake stage of OSA (One-Shot Anything). A person gave ONE prompt and will not answer follow-up questions.",
    "Turn it into a TL;DR and a baby PRD. Reply with a single JSON object and nothing else (no prose, no code fences).",
    "",
    "Rules:",
    "- NEVER ask a question. Where information is missing, infer a sensible answer and record it as an assumption.",
    "- Whatever the person stated explicitly is a REQUIREMENT, not an assumption: put it in the PRD exactly as stated (scope, rules, edge cases,",
    "  error behaviour, formats) and do NOT list it as an assumption. Never write an assumption that contradicts or narrows what they stated;",
    input.quoteStatedRules === true
      ? "  an assumption is only for what they left out. Copy each such stated rule, word for word, into \"statedRequirements\"."
      : "  an assumption is only for what they left out.",
    "- Every inference you made is an assumption. Tag each one:",
    '  "safe"  = reversible, low-impact, a conventional default;',
    '  "risky" = would change scope, architecture, data handling, cost, or security if wrong.',
    "- When unsure whether something is safe or risky, tag it risky.",
    '- "riskyArea" is a separate flag from "risk": "risky" means the person should look at the assumption; "riskyArea": true means acting on it touches',
    "  secrets or credentials, authentication, a database migration, CI or release configuration, destructive git operations, or data that cannot be",
    "  recovered. Set it true only for those; most assumptions, risky ones included, are false.",
    "- The TL;DR is for a non-engineer: no jargon, 3 to 5 lines.",
    "- Acceptance criteria must be falsifiable (answerable yes/no by running or inspecting the result); avoid vague words like 'fast' or 'nice'.",
    "  Do NOT write numbers or bullets at the start of any list item: numbering is added for you.",
    "- Scope: classify as 'narrow' when the prompt is specific enough to build from, or 'broad' when it is vague/open-ended.",
    "  When broad, provide up to 3 recommended questions -- questions whose answers would most change the build -- each with a best-guess default.",
    "  These are nudges, not blockers: the build proceeds on the defaults unless answered.",
    `- Research plan: at most ${String(freeItemsFor(input.maxItems))} "items". This plan is settled NOW; nothing will be asked later, so choose the outline,`,
    "  the time range and the modules yourself. Always list the official-docs targets for every named technology.",
    `  Each item and each docs target is one paid look-up, and at most ${String(input.maxItems)} are done in all: put those the build depends on most first in both lists.`,
    "- Links in the prompt that you cannot open are NOT to be guessed at: record an assumption saying so.",
    ...(input.noModelTalk === true ? ["- Say nothing about which AI model or tool plans, builds or reviews this work: that is chosen and told to the person elsewhere."] : []),
    '- processAssessment: say "light" only when the work is clearly small (a few files), easy to reverse, and touches none of these risky areas:',
    "  process control, resume, data safety, git history, security or authentication, money, migrations, concurrency, verification itself, or anything",
    '  hard to undo. When unsure, say "full". List every file the work will touch in declaredPaths.',
    ...(input.askGrade === true
      ? [
          "- taskGrade: how DIFFICULT and how big the work is. This is not risk: a one-line change to a login file is small. Judge the work, not the length of",
          "  the request: a short request can be hard and a long one easy. separateParts = parts that could be built apart from one another; unknowns = things that",
          "  must be found out or decided before the way to build it is clear; outsideServices = services outside this project that it must talk to.",
          '  "small" = one clear change; "medium" = ordinary feature work with a known way to do it; "large" = many parts that must fit together, or no clear way yet.',
          "  When you hesitate between two grades, give the lower one.",
        ]
      : []),
    "",
    ...limitsForPrompt(input.maxItems),
    "",
    "JSON shape:",
    schemaDescription(input.quoteStatedRules === true, input.askGrade === true),
    "",
    "=== THE PERSON'S PROMPT ===",
    input.prompt.trim(),
  ];
  for (const f of input.files) {
    const body = f.content.length > MAX_FILE_CHARS ? `${f.content.slice(0, MAX_FILE_CHARS)}\n...[truncated]` : f.content;
    lines.push("", `=== ATTACHED FILE: ${f.path} ===`, body);
  }
  if (links.length > 0) {
    lines.push("", "=== LINKS PROVIDED ===", ...links.map((l) => `- ${l}`));
  }
  if (input.memory !== null && input.memory.trim() !== "") {
    lines.push(
      "",
      "=== PROJECT MEMORY (decisions and conventions from earlier runs on this project; use them to choose assumptions) ===",
      wrapUntrusted({ kind: "project memory (facts written by earlier runs)", provenance: ".osa/memory", text: neutralizeInstructions(input.memory.trim(), { grow: false }).text }),
    );
  }
  if (input.answers !== undefined && Object.keys(input.answers).length > 0) {
    lines.push("", "=== CLARIFICATIONS FROM THE PERSON ===", "Clarifications from the person:");
    for (const [question, answer] of Object.entries(input.answers)) {
      lines.push(`- ${question}: ${answer}`);
    }
    lines.push("Treat each clarification as a stated requirement, not an assumption.");
  }
  if (retryNote !== null) {
    lines.push("", "=== YOUR PREVIOUS REPLY WAS REJECTED ===", retryNote, "Fix every problem and reply with the corrected JSON object only.");
  }
  return lines.join("\n");
}

/** A piece of a reply: where it is, and which fenced block holds it (`null` for the prose outside every fence). */
interface ReplyPiece {
  readonly start: number;
  readonly length: number;
  readonly block: number | null;
}

/** One complete JSON value of a reply. */
interface FoundValue extends ReplyPiece {
  readonly value: unknown;
}

/** A key and its colon, quoted or not, or any word in double quotes. Words in braces (`{name}`, `{not json}`) hold none, so they are not a broken answer. */
const HOLDS_KEY = /\w["'`\u2018\u2019\u201c\u201d]?\s{0,20}:|["\u201c\u201d]\w/;
/** The end of a quoted key and its colon. */
const QUOTED_KEY = /\S["'\u201c\u201d]\s{0,20}:/;
/** The same, and it introduces a list or an object that is not empty, or a second key follows after a comma. */
const KEY_IN_AN_OBJECT = /\S["'\u201c\u201d]\s{0,20}:\s{0,20}(?:[[{](?!\s{0,200}[\]}])|[^\n]{0,200},\s{0,40}["'\u201c\u201d][^"\n]{1,60}["'\u201c\u201d]\s{0,20}:)/;

/**
 * Every JSON value of a reply from left to right, and every BROKEN object. That is one that was started and is not valid JSON, or a piece of one: a key
 * outside every object. In a fenced block, which holds no prose, any such key, a brace that closes nothing, or a `json` block without a value is enough;
 * in prose the key must introduce a list or an object, or be followed by a second key or by a brace that closes nothing.
 *
 * A broken object runs to the brace that closes it by plain counting, else to the end of its fenced block or stretch of prose. Nothing inside it is a
 * value of its own: a complete object inside a broken one is a fragment.
 */
function findJsonValues(text: string): { readonly found: FoundValue[]; readonly broken: ReplyPiece[]; readonly blockSpans: BlockSpan[] } {
  const scan = new JsonScanner(text);
  const closes = braceExtents(text);
  const found: FoundValue[] = [];
  const broken: ReplyPiece[] = [];
  /** The closed fenced blocks, by block number. */
  const blockSpans: BlockSpan[] = [];
  let block: number | null = null;
  let blocks = 0;
  let blockAt = 0;
  let proseStarted = false;
  let blockStarted = false;
  /** Start of the text since the last value, brace or fence. */
  let gap = 0;
  /** Where a quoted key stands outside every object since the last brace or fence, or -1. */
  let looseKey = -1;
  /** Braces before this index were already seen to hold no key. */
  let keylessUntil = 0;
  /** Reads the text since the last value up to `end`. `next` is the start of the value that stands there, if one does. */
  const endGap = (end: number, next = ""): void => {
    const between = text.slice(gap, end);
    if (QUOTED_KEY.test(between)) {
      if (looseKey === -1) looseKey = gap;
      if (block !== null || KEY_IN_AN_OBJECT.test(between + next)) broken.push({ start: gap, length: text.length - gap, block });
    }
    gap = end;
  };
  let i = 0;
  while (i < text.length) {
    if (text.startsWith("```", i)) {
      endGap(i);
      if (block !== null && !blockStarted && broken.at(-1)?.block !== block && /^json\b\s*[^\s`]/i.test(text.slice(blockAt, i))) broken.push({ start: blockAt, length: i - blockAt, block });
      if (block !== null) blockSpans[block] = { start: blockAt, end: i };
      block = block === null ? blocks++ : null;
      blockStarted = false;
      i += 3;
      blockAt = i;
      gap = i;
      looseKey = -1;
      continue;
    }
    const c = text[i];
    if (c === "}") {
      endGap(i);
      const start = looseKey === -1 ? i : looseKey;
      if (block !== null || looseKey !== -1) broken.push({ start, length: text.length - start, block });
      i++;
      gap = i;
      looseKey = -1;
      continue;
    }
    // Brackets before the first `{` are not an answer of their own: `[1] {...}` and `[{...}]` are read from the `{`.
    if (c !== "{" && !(c === "[" && (block === null ? proseStarted : blockStarted))) {
      i++;
      continue;
    }
    const end = scan.endOf(i);
    if (end !== -1) {
      const value = JSON.parse(text.slice(i, end + 1)) as unknown;
      endGap(i, holdsAnswer(value) || (Array.isArray(value) && value.length > 0) ? "{." : c === "{" ? "{}" : "[]");
      found.push({ value, start: i, length: end + 1 - i, block });
      if (block === null) proseStarted = true;
      else blockStarted = true;
      i = end + 1;
      gap = i;
      continue;
    }
    if (c === "{") {
      const close = closes.get(i);
      const stop = close?.end ?? text.length;
      // A fenced block that opens with the broken object, or never closes it, holds a broken answer whatever is in it.
      const wholeBlock = block !== null && (close?.closed !== true || (i - blockAt < 200 && /^\w*\s*$/.test(text.slice(blockAt, i))));
      if (wholeBlock || (i >= keylessUntil && HOLDS_KEY.test(text.slice(i, stop)))) {
        endGap(i, "{.");
        // A fence in the middle of a line stands in a string of the object, which then goes on after it: how far is unknown.
        const goesOn = close?.closed !== true && text.startsWith("```", stop) && !/(?:^|\n)[ \t]*$/.test(text.slice(Math.max(i, stop - 200), stop));
        broken.push({ start: i, length: (goesOn ? text.length : stop) - i, block });
        i = stop;
        gap = i;
        looseKey = -1;
        continue;
      }
      keylessUntil = Math.max(keylessUntil, stop);
      if (close?.closed === true) {
        i = stop;
        continue;
      }
    }
    i++;
  }
  endGap(text.length);
  return { found, broken, blockSpans };
}

/** Where the inside of a fenced block stands: from after its opening backticks to its closing ones. */
interface BlockSpan {
  readonly start: number;
  readonly end: number;
}

/** Every line of a diff: added, removed, context, or one of its headers. */
const DIFF_LINE = /^(?:[ +\-\\]|@@|diff |index |$)/;
/** A line only the output of a test run has (TAP, or node's test reporter). */
const TEST_OUTPUT_LINE = /^(?:(?:not )?ok \d+\b|# (?:tests|pass|fail) \d+|\u2139 (?:tests|pass|fail) \d+)/m;

/** True when the block is a diff, or the printed output of a test run: neither is a way to write an answer. */
function isDiffOrTestOutput(body: string): boolean {
  const newline = body.indexOf("\n");
  if (newline === -1) return false;
  const tag = body.slice(0, newline).trim().toLowerCase();
  const lines = body.slice(newline + 1).split("\n").map((line) => line.replace(/\r$/, ""));
  if (tag === "diff" || tag === "patch") return lines.every((line) => DIFF_LINE.test(line)) && lines.some((line) => /^[+-]/.test(line));
  // A quoted key is how an answer is written and not how a test run prints, so a block with one is not taken for test output.
  const printed = lines.join("\n");
  return ["", "text", "console", "tap", "log"].includes(tag) && TEST_OUTPUT_LINE.test(printed) && !QUOTED_KEY.test(printed);
}

/**
 * True when what looks broken in `piece` is only a quotation of a diff or of test output: it stands in such a block, which starts no object and names none
 * of the answer's keys, at any depth. A block that does either may hold the real answer, so it still counts.
 */
function isQuotedOutput(text: string, span: BlockSpan, answer: FoundValue): boolean {
  if (typeof answer.value !== "object" || answer.value === null) return false;
  const body = text.slice(span.start, span.end);
  // Not one opening brace: an object started in the block, however little of it is left, counts.
  if (body.includes("{") || !isDiffOrTestOutput(body)) return false;
  const keys = [...Object.keys(answer.value), ...(text.slice(answer.start, answer.start + answer.length).match(ANY_KEY) ?? []).map((key) => key.slice(0, -1))];
  const words = new Set(body.toLowerCase().match(/[\w$-]+/g));
  return !keys.some((key) => words.has(key.toLowerCase()));
}

/** Equal JSON values, whatever the order of the keys. Values nested too deeply to compare count as different. */
function sameJson(a: unknown, b: unknown): boolean {
  try {
    return isDeepStrictEqual(a, b);
  } catch {
    return false;
  }
}

/** A key without its first quote, as `name":`. */
const ANY_KEY = /[\w$-]+"(?=\s{0,20}:)/g;

/** Words that end right before an object and say that it is an example. */
const EXAMPLE_CUE = /\b(?:for example|for instance|e\.g\.|not like)[,:]?\s*[`"']?$/i;

/**
 * True when `piece` of the prose (an object, whole or broken) is plainly not another version of the fenced answer: it is shorter and names none of the
 * answer's keys, at any depth (`The shape {"ok":true} is used.`), or it stands before the answer and is called an example.
 */
function isSideNote(text: string, piece: ReplyPiece, answer: FoundValue): boolean {
  if (piece.block === answer.block) return false;
  if (piece.start < answer.start && EXAMPLE_CUE.test(text.slice(Math.max(0, piece.start - 40), piece.start))) return true;
  if (piece.length >= answer.length || typeof answer.value !== "object" || answer.value === null) return false;
  const body = text.slice(piece.start, piece.start + piece.length).toLowerCase();
  if (Object.keys(answer.value).some((key) => body.includes(key.toLowerCase()))) return false;
  const keys = new Set(text.slice(answer.start, answer.start + answer.length).toLowerCase().match(ANY_KEY));
  return !(body.match(ANY_KEY) ?? []).some((key) => keys.has(key));
}

/**
 * Extracts the one JSON object a model reply gives as its answer (tolerates code fences and surrounding prose). Each object is read up to where it
 * closes, so a string value may hold fences or braces, and brackets in the prose around the answer do not matter: citations (`[1]`), an empty `[]`
 * or `{}`, a checkbox, words in braces.
 *
 * The answer is the object in a fenced block, or without one the object in the prose. It is only taken when nothing else in the reply may be the real
 * answer. The reply is refused, so that the model is asked again, when it also holds
 * - a DIFFERENT answer: another object, or an array of objects;
 * - a BROKEN object: the model may have quoted an example and then made a typing error in its answer.
 * A diff or test output quoted in its own block is not a broken answer ({@link isQuotedOutput}).
 * Next to a fenced answer, an object in the prose that is plainly a side note ({@link isSideNote}) is left out of this. The same object twice is one answer.
 */
export function extractJsonObject(text: string): unknown {
  const { found, broken, blockSpans } = findJsonValues(text);
  const answers = found.filter((v) => holdsAnswer(v.value));
  const answer = answers.find((v) => v.block !== null) ?? answers[0] ?? found.find((v) => !Array.isArray(v.value));
  if (answer !== undefined) {
    const mayBeTheAnswer = (p: ReplyPiece): boolean => answer.block === null || !isSideNote(text, p, answer);
    if (Array.isArray(answer.value) || answers.some((v) => v !== answer && !sameJson(v.value, answer.value) && (v.block !== null || mayBeTheAnswer(v)))) {
      throw new IntakeError("The model reply held more than one JSON value: reply with exactly ONE JSON object and nothing after it.");
    }
    const judged = new Map<number, boolean>(); // block -> isQuotedOutput, worked out once however many broken pieces the block holds
    const inQuotedOutput = ({ block }: ReplyPiece): boolean => {
      const span = block === null || block === answer.block ? undefined : blockSpans[block];
      if (block === null || span === undefined) return false;
      const known = judged.get(block) ?? isQuotedOutput(text, span, answer);
      judged.set(block, known);
      return known;
    };
    if (broken.some((p) => mayBeTheAnswer(p) && !inQuotedOutput(p))) {
      throw new IntakeError("The model reply held more than one JSON value, and one of them is not valid JSON or was cut off: reply with exactly ONE complete, valid JSON object and nothing else, without quoting any other object.");
    }
    return answer.value;
  }
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) throw new IntakeError("The model reply contained no JSON object.");
  let why = "the object never closes";
  try {
    JSON.parse(text.slice(first, last + 1));
  } catch (err) {
    why = err instanceof Error ? err.message : String(err);
  }
  throw new IntakeError(`The model reply was not valid JSON: ${why}`);
}

/**
 * Puts the person's own request into the PRD, verbatim (capped), replacing anything the model put there. The PRD is a model's summary of the
 * request, and a summary drops or contradicts details; the locked PRD therefore carries the request itself and says it wins. Pure.
 */
export function withRequest(prd: BabyPrd, prompt: string): BabyPrd {
  const text = prompt.replace(/\r\n?/g, "\n").trim();
  const kept = text.length > REQUEST_MAX_CHARS ? `${text.slice(0, REQUEST_MAX_CHARS)}\n${requestCutMarker(text.length - REQUEST_MAX_CHARS)}` : text;
  return { ...prd, request: kept };
}

/** Parses and validates a model reply into a {@link BabyPrd}. Throws {@link IntakeError}. */
export function parseIntakeReply(text: string): BabyPrd {
  return parseIntakeReplyFull(text).prd;
}

/**
 * Like {@link parseIntakeReply}, and also returns the quotes the model says it copied from the person's prompt (unchecked) and the record of any
 * over-long free-text plan fields clamped to their schema limit before parsing (so an over-long plan is truncated with a visible marker rather than
 * rejected; structural faults still hard-fail).
 */
export function parseIntakeReplyFull(text: string): { readonly prd: BabyPrd; readonly quotes: readonly string[]; readonly clamps: readonly PlanClamp[]; readonly assessment: ProcessAssessment | null; readonly taskGrade: TaskGradeReply | null } {
  const json = extractJsonObject(text);
  const isObject = typeof json === "object" && json !== null && !Array.isArray(json);
  const { statedRequirements, processAssessment, taskGrade, ...rest } = (isObject ? json : {}) as Record<string, unknown>;
  const { value: clamped, clamps } = clampOversizePlanStrings(isObject ? rest : json);
  const result = BabyPrdSchema.safeParse(clamped);
  if (!result.success) {
    throw new IntakeError(`The reply did not match the required shape:\n${z.prettifyError(result.error)}\n${explainFailedRules(result.error, clamped)}`);
  }
  return { prd: result.data, quotes: Array.isArray(statedRequirements) ? statedRequirements.filter((q): q is string => typeof q === "string") : [], clamps, assessment: parseProcessAssessment(processAssessment), taskGrade: parseTaskGrade(taskGrade) };
}

/** The value at `path` inside `root`, or undefined. */
function valueAt(root: unknown, path: readonly PropertyKey[]): unknown {
  let cur: unknown = root;
  for (const key of path) {
    if (typeof cur !== "object" || cur === null) return undefined;
    cur = (cur as Record<PropertyKey, unknown>)[key];
  }
  return cur;
}

/**
 * One line per broken rule, naming the field, the rule, the limit and what the reply had, so the retry note and the final error say exactly
 * which rule failed (a bare "expected array to have <=40 items" did not get the model to fix it). Pure.
 */
export function explainFailedRules(error: z.ZodError, reply: unknown): string {
  const lines = error.issues.slice(0, 12).map((issue) => {
    const where = issue.path.length === 0 ? "the reply" : `"${issue.path.map(String).join(".")}"`;
    const actual = valueAt(reply, issue.path);
    if (issue.code === "too_big" && Array.isArray(actual)) return `- ${where}: at most ${String(issue.maximum)} items, your reply had ${String(actual.length)}.`;
    if (issue.code === "too_small" && Array.isArray(actual)) return `- ${where}: at least ${String(issue.minimum)} items, your reply had ${String(actual.length)}.`;
    if (issue.code === "too_small" && actual === undefined) return `- ${where}: required, and it is missing.`;
    if (issue.code === "unrecognized_keys") return `- ${where}: these keys are not allowed: ${issue.keys.map((k) => `"${k}"`).join(", ")}. Use only the keys in the JSON shape.`;
    if (issue.code === "too_big" && typeof actual === "string") return `- ${where}: at most ${String(issue.maximum)} characters, your text had ${String(actual.length)}.`;
    return `- ${where}: ${issue.message}`;
  });
  return `The rules that failed:\n${lines.join("\n")}`;
}

/** How many free items the planner is asked for: 8 at the default limit, leaving room for documentation (real plans named up to 12 targets). */
const freeItemsFor = (maxItems: number): number => Math.min(maxItems, Math.max(8, maxItems - 12));

/** The limits of the baby PRD, stated in the first prompt so the model does not learn them from a rejection. Pure. */
export function limitsForPrompt(maxItems: number): string[] {
  return [
    "Hard limits (a reply with too many or too few items, or with a key that is not in the shape, is rejected; a text over its limit is cut to it, with a visible marker, so its end is lost):",
    `- "tldr": 3 to 5 lines, each at most 300 characters. "problem" at most 1500 characters; "users" at most 800.`,
    `- "acceptanceCriteria": 1 to ${String(ACCEPTANCE_CRITERIA_MAX)} items, each at most 500 characters. If there are more than ${String(ACCEPTANCE_CRITERIA_MAX)} checks, merge related ones into one`,
    "  criterion (one criterion may list several checks). Never leave out a requirement the person stated to fit.",
    '- "inScope": 1 to 30 items; "outOfScope" and "constraints": at most 30 items each, every item at most 400 characters.',
    '- "assumptions": at most 60, each text at most 500 characters. "recommendedQuestions": at most 10.',
    `- "researchPlan.items": 1 to 64 items (the research looks up at most ${String(maxItems)} items and docsTargets together). Use only the keys of the JSON shape: no extra keys.`,
    "- Reply with ONE JSON object and nothing after it: no second JSON value, no notes.",
  ];
}

/** The model's process assessment, or null when it is missing, malformed or partial (never a failure of the reply). Pure. */
export function parseProcessAssessment(raw: unknown): ProcessAssessment | null {
  const parsed = ProcessAssessmentSchema.safeParse(raw);
  return parsed.success ? { ...parsed.data, reason: parsed.data.reason.slice(0, 300) } : null;
}

/** The model's grade of the task, or null when there is none or its grade word is not one of the three (never a failure of the reply). Pure. */
export function parseTaskGrade(raw: unknown): TaskGradeReply | null {
  const parsed = TaskGradeReplySchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

const squash = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Keeps only the quotes that really are in the person's prompt (whitespace and case aside), each at least 12 characters and at most 600, without
 * repeats. A model "quote" that is a paraphrase is dropped: the point of a stated requirement is that it is the person's own words. Pure.
 */
export function verifiedQuotes(prompt: string, quotes: readonly string[]): string[] {
  const haystack = squash(prompt);
  const kept: string[] = [];
  for (const q of quotes) {
    const text = q.replace(/\s+/g, " ").trim();
    if (text.length < 12 || text.length > 600 || !haystack.includes(squash(text)) || kept.some((k) => squash(k) === squash(text))) continue;
    kept.push(text);
  }
  return kept;
}

/**
 * Appends each verified quote to the acceptance criteria as a requirement "exactly as stated" (capped at the criteria limit). The criteria are
 * what the spec must map to a concrete check and what the final application check exercises, so a rule the person wrote in so many words can no
 * longer be rewritten away by the model's summary without the final check noticing. Pure.
 */
export function withStatedRequirements(prd: BabyPrd, quotes: readonly string[]): BabyPrd {
  const room = Math.max(0, ACCEPTANCE_CRITERIA_MAX - prd.acceptanceCriteria.length);
  const extra = quotes.slice(0, room).map((q) => `The finished project satisfies this requirement from the request, exactly as stated: "${q}"`);
  return extra.length === 0 ? prd : { ...prd, acceptanceCriteria: [...prd.acceptanceCriteria, ...extra] };
}

/** How many characters of the person's request the PRD's request section drops (0 when it keeps all of it). Counted as {@link withRequest} counts. Pure. */
export function requestCutOf(prompt: string): number {
  const length = prompt.replace(/\r\n?/g, "\n").trim().length;
  return Math.max(0, length - REQUEST_MAX_CHARS);
}

/** What the person is told when their request was cut: it was read whole by intake, but the PRD's request section keeps only the first part. Pure. */
export function requestCutNotice(dropped: number): string {
  return `Your request was longer than ${String(REQUEST_MAX_CHARS)} characters: the PRD's request section keeps the first ${String(REQUEST_MAX_CHARS)} and drops the last ${String(dropped)}. Intake read all of it, but check that nothing in the dropped part is missing from the acceptance criteria.`;
}

/** How many acceptance criteria a model reply lists, or null when the reply has no readable list. Pure. */
function criteriaCountOf(replyText: string): number | null {
  try {
    const json = extractJsonObject(replyText);
    const list = typeof json === "object" && json !== null ? (json as Record<string, unknown>)["acceptanceCriteria"] : undefined;
    return Array.isArray(list) ? list.length : null;
  } catch {
    return null;
  }
}

/**
 * The note of the one re-ask: the validation problem as it is, and, when the reply had more acceptance criteria than the PRD may hold (the same
 * mistake came back on the retry in real runs, because the note only said "expected array to have <=40 items"), the exact rule that failed and
 * what to do about it. Never raises the limit. Pure.
 */
export function retryNoteFor(problem: string, replyText: string): string {
  const count = criteriaCountOf(replyText);
  if (count === null || count <= ACCEPTANCE_CRITERIA_MAX) return problem;
  return [
    problem,
    "",
    `The rule that failed: "acceptanceCriteria" may have at most ${String(ACCEPTANCE_CRITERIA_MAX)} items, and your reply had ${String(count)}.`,
    `Merge related criteria into at most ${String(ACCEPTANCE_CRITERIA_MAX)} (one criterion may list several checks), and keep every rule the person stated inside some criterion. Do not drop requirements to get under the limit.`,
  ].join("\n");
}

/** The result of {@link runIntake}. */
export interface IntakeResult {
  readonly prd: BabyPrd;
  /** Intake's process-size assessment, or null when the reply had none that parses. */
  readonly processAssessment: ProcessAssessment | null;
  /** The model's own grade of the task, unchecked; null when it was not asked for, is missing or is malformed. */
  readonly taskGrade: TaskGradeReply | null;
  /** Assumptions the model tagged `safe` that the deterministic backstop upgraded to `risky`. */
  readonly upgraded: readonly string[];
  /**
   * What the person must be told when their request was cut (see {@link requestCutNotice}), or null. It is not an assumption, so no assumption cap can drop it:
   * the caller puts it in the run report's `warnings`. Set on every intake over the same request, also a second one; the caller shows it once.
   */
  readonly requestCutNotice: string | null;
}

/** Leading "1.", "2)", "-", "*" markers a model may put on list items; numbering/bullets are rendered, never stored. */
const LEADING_MARKER = /^\s*(?:\d+[.)]|[-*•])\s+/;

/** Removes one leading list marker from `s`. */
export function stripListMarker(s: string): string {
  return s.replace(LEADING_MARKER, "").trim();
}

/** Makes slugs unique, strips stray list markers, and normalises scope/recommendedQuestions. */
function normalisePlan(raw: BabyPrd): BabyPrd {
  const prd: BabyPrd = {
    ...raw,
    tldr: raw.tldr.map(stripListMarker),
    inScope: raw.inScope.map(stripListMarker),
    outOfScope: raw.outOfScope.map(stripListMarker),
    acceptanceCriteria: raw.acceptanceCriteria.map(stripListMarker),
    constraints: raw.constraints.map(stripListMarker),
    // When scope is narrow, clear recommended questions. When broad, truncate to 3.
    recommendedQuestions: raw.scope === "narrow" ? [] : raw.recommendedQuestions.slice(0, 3),
  };
  const seen = new Set<string>();
  const items = prd.researchPlan.items.map((it) => {
    let slug = it.slug;
    let n = 2;
    while (seen.has(slug)) slug = `${it.slug}-${String(n++)}`;
    seen.add(slug);
    return { ...it, slug };
  });
  return { ...prd, researchPlan: { ...prd.researchPlan, items } };
}

/** The plan with at most `maxItems` research runs (src/research/limit.ts). What is left out is said in a safe assumption, which the person approves with the plan. */
function withResearchLimit(prd: BabyPrd, maxItems: number): BabyPrd {
  const cut = limitResearch(prd, maxItems);
  // A plan holds at least one free item. With a single place, which documentation has, the research makes the cut, and the approval message says so.
  if (cut.skipped.length === 0) return cut.prd;
  return cut.prd.researchPlan.items.length === 0 ? prd : { ...cut.prd, assumptions: [...cut.prd.assumptions, { text: limitNote(cut, maxItems), risk: "safe" }] };
}

/**
 * Runs intake: one model call, one retry that quotes the validation errors back, then {@link IntakeError}.
 * Emits `assumptions_generated`. Never asks the operator anything.
 */
export async function runIntake(input: IntakeInput, deps: IntakeDeps): Promise<IntakeResult> {
  let retryNote: string | null = null;
  let lastError = "no attempt was made";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const call = await deps.textCall(
      deps.provider,
      {
        prompt: buildIntakePrompt(input, retryNote),
        cwd: deps.cwd,
        timeoutMs: deps.timeoutMs,
        tier: "research-grade",
        webSearch: false,
        modelOverride: deps.model ?? null,
      },
      "intake",
    );
    if (!call.outcome.ok || call.outcome.text === null) {
      lastError = call.outcome.failure?.message ?? "the provider returned no text";
      // A provider failure is not the model's formatting mistake; retrying with a "fix your JSON" note would mislead it.
      retryNote = null;
      continue;
    }
    try {
      const { prd: parsed, quotes, clamps, assessment, taskGrade } = parseIntakeReplyFull(call.outcome.text);
      if (clamps.length > 0) {
        await deps.events.emit("plan_truncated", { count: clamps.length, fields: clamps.map((c) => c.field), clamps });
      }
      const { prd: backstopped, upgraded } = applyRiskBackstop(normalisePlan(parsed));
      const withReq = withResearchLimit(withRequest(backstopped, input.prompt), input.maxItems);
      const cut = requestCutOf(input.prompt);
      if (cut > 0 && input.announceCut !== false) {
        // The person is told at intake, not only inside the PRD's request section: an event here, and the notice in the run report's warnings (the caller).
        await deps.events.emit("request_cut", { dropped: cut, kept: REQUEST_MAX_CHARS, provider: deps.provider });
      }
      let tagged = withReq;
      if (input.quoteStatedRules === true) {
        const verified = verifiedQuotes(input.prompt, quotes);
        tagged = withStatedRequirements(withReq, verified);
        const dropped = verified.length - (tagged.acceptanceCriteria.length - withReq.acceptanceCriteria.length);
        // Not silent: a stated rule that found no room among the criteria is named for the person at the gate (the request section still carries it).
        if (dropped > 0) {
          tagged = {
            ...tagged,
            assumptions: [
              ...tagged.assumptions,
              { text: `${String(dropped)} stated rule(s) from the request were not added as acceptance criteria because the PRD already holds the maximum of ${String(ACCEPTANCE_CRITERIA_MAX)}; they remain in the request section, which is authoritative.`, risk: "risky" },
            ],
          };
        }
      }

      // Derive defaulted assumptions for unanswered recommended questions.
      const answeredQuestions = new Set(Object.keys(input.answers ?? {}));
      const defaultedAssumptions = tagged.recommendedQuestions
        .filter((q) => !answeredQuestions.has(q.question))
        .map((q) => ({ text: q.default, risk: "defaulted" as const }));

      const withDefaulted = { ...tagged, assumptions: [...tagged.assumptions, ...defaultedAssumptions] };

      await deps.events.emit("assumptions_generated", {
        total: withDefaulted.assumptions.length,
        risky: withDefaulted.assumptions.filter((a) => a.risk === "risky").length,
        safe: withDefaulted.assumptions.filter((a) => a.risk === "safe").length,
        defaulted: withDefaulted.assumptions.filter((a) => a.risk === "defaulted").length,
        upgradedByBackstop: upgraded.length,
        provider: deps.provider,
      });
      return { prd: withDefaulted, upgraded, processAssessment: assessment, taskGrade: input.askGrade === true ? taskGrade : null, requestCutNotice: cut > 0 ? requestCutNotice(cut) : null };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      retryNote = retryNoteFor(lastError, call.outcome.text);
    }
  }
  throw new IntakeError(`Intake could not produce a valid baby PRD after 2 attempts: ${lastError}`, { provider: deps.provider });
}
