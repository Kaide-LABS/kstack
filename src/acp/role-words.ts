// "use haiku for the builder", "sonnet 5.5 reviews", "opus for planning": who does which job in this run, said in the chat. The words that say so are taken
// out of the message, so they are never part of what is built. Only a whole clause counts ("an app where haiku reviews essays" is left alone), and nothing
// quoted: not text in quotes, a code block or a line that starts with ">". Pure.

import { namedModel, soundsLikeModel } from "../adapters/model-words.ts";
import type { NamedModel } from "../adapters/model-words.ts";

export const CHAT_ROLES = ["planner", "researcher", "crossChecker", "builder", "reviewer"] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];
export type ChatRoles = Partial<Record<ChatRole, NamedModel>>;

export interface RoleWords {
  readonly roles: ChatRoles;
  /** The message without the words that named a role. */
  readonly rest: string;
  /** Those words, as written. */
  readonly taken: readonly string[];
  /** Names given for a job that KStack does not know, or two names for one job. Nothing may start on such a message. */
  readonly unknown: readonly string[];
  /** A clause that reads like a wish about models and cannot be read as one: it stays in `rest`. A short reply at a stop with one is asked about. */
  readonly unclear: readonly string[];
  /** Words that name a model and a job and are left in `rest` on purpose: part of an answer, or of a list of what is built. */
  readonly kept: readonly string[];
}

const AGENTS: Readonly<Record<string, ChatRole>> = { builder: "builder", builders: "builder", implementer: "builder", coder: "builder", reviewer: "reviewer", planner: "planner", researcher: "researcher", "cross-checker": "crossChecker", crosschecker: "crossChecker", "cross checker": "crossChecker" };
const ACTIVITIES: Readonly<Record<string, ChatRole>> = {
  build: "builder", builds: "builder", building: "builder", coding: "builder", code: "builder", codes: "builder", implementation: "builder",
  review: "reviewer", reviews: "reviewer", reviewing: "reviewer",
  plan: "planner", plans: "planner", planning: "planner",
  research: "researcher", researches: "researcher", researching: "researcher",
  // The words KStack itself prints for the cross-checker.
  "check the research": "crossChecker", "checks the research": "crossChecker", "checking the research": "crossChecker",
};
const alternatives = (o: Readonly<Record<string, ChatRole>>): string => Object.keys(o).sort((a, b) => b.length - a.length).join("|");
const AGENT = alternatives(AGENTS);
const ROLE = `${AGENT}|${alternatives(ACTIVITIES)}`;
/** Stands where "and" joins two jobs of one name ("for planning and review"), so that they are not two clauses. */
const JOIN = "\\u0001\\d+\\u0001";
const ROLES = `(?:${ROLE})(?:${JOIN}(?:${ROLE}))*`;
const VERBS = "checks the research|check the research|checking the research|builds|build|building|reviews|review|reviewing|plans|plan|planning|researches|research|codes|code|coding";
const NAME = "([a-z0-9][\\w./-]*(?: [\\w./-]+){0,3}?)";
const LEAD = "(?:(?:please|ok|okay|yes|and|also|then|but|now|this time|for this (?:one|run)|i want|i d like|i'd like) )*";
const TAIL = "(?: (?:please|too|instead|as well|this time|for this (?:one|run)|for this))*";

/** `use haiku for the builder`, `opus for planning`, `sonnet as reviewer`. */
const FOR = new RegExp(`^${LEAD}(use |let |have |give me |put )?${NAME} (?:for|as|on) (?:(?:the|my|all the) )?(${ROLES})(?: (?:role|job|part|step|stage))?${TAIL}$`);
/** `sonnet 5.5 reviews`, `haiku should do the building`, `let opus plan`. */
const DOES = new RegExp(`^${LEAD}(let |have )?${NAME} (?:(?:should|will|can|must|to) )?(?:(?:do|does) (?:the )?)?((?:${VERBS})(?:${JOIN}(?:${VERBS}))*)(?: it)?${TAIL}$`);
/** `builder: haiku`, `the reviewer should be opus`. */
const IS = new RegExp(`^${LEAD}(?:the )?(${AGENT}) ?(?:is|=|:|should be|will be) ?${NAME}${TAIL}$`);
/** `review with opus`, `build it using haiku`. */
const WITH = new RegExp(`^${LEAD}(build|review|plan|research)(?: it)? (?:with|using|by) ${NAME}${TAIL}$`);
/** Where the second of two joined jobs ends. */
const JOB_END = "(?=\\s*(?:$|[.!?;,\\n]|(?:please|too|instead|this time)\\b|(?:and|then) (?:go|start|approve)\\b))";
const JOINER = "\\s*(?:&|\\+|,?\\s+and\\s)\\s*(?:(?:the|for) )*";
const JOINED = [new RegExp(`\\b(?:for|as|on) (?:(?:the|my|all the) )?(?:${ROLE})(?:${JOINER}(?:${ROLE})\\b)+${JOB_END}`, "gi"), new RegExp(`\\b(?:${VERBS})(?:${JOINER}(?:${VERBS})\\b)+${JOB_END}`, "gi")];
/** Words that stand where a name would, in ordinary sentences: "use it for the build". */
const NOT_A_NAME = /^(?:a|an|the|it|them|this|that|these|those|my|our|your|one|some|any|each|no|not|i|we|you)\b/;

interface Found {
  readonly roles: readonly ChatRole[];
  readonly name: string;
  /** Written as a job word after or before a name, without "for the ...": also how a list of what is built reads. */
  readonly loose: boolean;
}

function readClause(clause: string): Found | null {
  const forForm = FOR.exec(clause);
  const does = forForm === null ? DOES.exec(clause) : null;
  const is = forForm === null && does === null ? IS.exec(clause) : null;
  const withForm = forForm === null && does === null && is === null ? WITH.exec(clause) : null;
  const [role, name] = forForm !== null ? [forForm[3], forForm[2]] : does !== null ? [does[3], does[2]] : is !== null ? [is[1], is[2]] : withForm !== null ? [withForm[1], withForm[2]] : [undefined, undefined];
  if (role === undefined || name === undefined) return null;
  // Only a tool or model KStack can recognise by its shape is a wish about models: "the reviewer is anonymous" is part of what is built.
  if (namedModel(name) === null && (!soundsLikeModel(name) || NOT_A_NAME.test(name) || name.split(" ").length > 3 || /(?:^| )(?:is|are|not|no|don't|maybe|good)(?: |$)/.test(name))) return null;
  return { roles: role.split(new RegExp(JOIN)).map((r) => AGENTS[r] ?? (ACTIVITIES[r] as ChatRole)), name, loose: does !== null || withForm !== null };
}

/** Whether words speak of a model KStack knows and of a job. */
const speaksOfBoth = (clause: string): boolean => clause.split(" ").some((w) => soundsLikeModel(w) && namedModel(w) !== null) && new RegExp(`\\b(?:${ROLE})\\b`).test(clause);

const normalise = (s: string): string => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim().replace(/[.!?;,:\s]+$/, "");

/** Where one clause ends and the next begins. A dot inside "5.5" ends nothing. */
const BREAK = /([.!?;:]+(?=\s|$)|,(?=\s|$)|\n|\s+(?:and|but|then|also)\s+|(?<!\b(?:build|review|plan|research)(?: it)?)\s+with\s+)/i;

/** A clause that is only a go-ahead or an approval: what follows its "and" stands for itself too. */
const DECIDES = /^(?:(?:ok|okay|yes) )?(?:go|go ahead|start|approve)$/;
/** A clause that says nothing about what is built. */
const EMPTY_TALK = /^(?:(?:please|thanks|thank you|ok|okay|yes)(?: |$))*$/;

/** A line that starts with a number is an answer or a correction: all of it is the person's own words about what is built. */
const NUMBERED = /^[ \t]*(?:correct\s+)?\d+\s*[:.)-][ \t]*\S.*$/gim;

/** Quoted words and code are the text of somebody or something else, or part of what is built. */
const QUOTED = /```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|^[ \t]*>.*$/gm;

/** `hauku builds`: a word that does one of the jobs. */
const SOMEBODY = new RegExp(`^${LEAD}([a-z][\\w.-]*) (?:builds|reviews|plans|researches|codes)${TAIL}$`);
/** Words that stand before such a word in a change of what is built: "add reviews". */
const CHANGE_WORD = /^(?:add|remove|drop|show|hide|keep|allow|support|include|enable|disable|list|sort|export|import|send|save|make|write|fix|no|with|without|more|fewer|all)$/;

/**
 * The names in a reply that is nothing but "<name> builds" (or reviews, plans ...) with a name KStack does not know, so that a typo is asked about before a
 * new plan is paid for. None when the reply says anything else as well: a longer sentence is a change. Pure.
 */
export function namesNotKnown(rest: string): string[] {
  const clauses = rest.split(BREAK).filter((_c, i) => i % 2 === 0).map(normalise).filter((c) => !EMPTY_TALK.test(c) && !DECIDES.test(c));
  const names = clauses.map((c) => SOMEBODY.exec(c)?.[1]);
  return names.every((n): n is string => n !== undefined && namedModel(n) === null && !NOT_A_NAME.test(n) && !CHANGE_WORD.test(n)) ? names : [];
}

export function readRoleWords(text: string): RoleWords {
  const quoted: string[] = [];
  const hidden: string[] = [];
  const mask = (q: string): string => `\u0000${String(quoted.push(q) - 1)}\u0000`;
  const masked = text.replace(QUOTED, mask).replace(NUMBERED, (line) => {
    if (speaksOfBoth(normalise(line))) hidden.push(line.trim());
    return mask(line);
  });
  const joiners: string[] = [];
  const joined = JOINED.reduce((s, pattern) => s.replace(pattern, (m) => m.replace(new RegExp(JOINER, "gi"), (j) => `\u0001${String(joiners.push(j) - 1)}\u0001`)), masked);
  const unjoin = (s: string): string => s.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => joiners[Number(i)] as string);
  // A line that was masked may itself hold quoted words.
  const restore = (s: string): string => unjoin(s).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => restore(quoted[Number(i)] as string));
  // `builder: haiku` is one clause, though a colon usually ends one.
  const parts = joined.replace(new RegExp(`\\b(${AGENT})\\s*:\\s*`, "gi"), "$1 = ").split(BREAK);
  const clauseAt = (i: number): string => normalise(parts[i] ?? "");
  const foundAt = (i: number): Found | null => {
    const clause = clauseAt(i);
    return clause === "" || /\u0000/.test(clause) ? null : readClause(clause);
  };
  /** Whether clause `i` says something about what is built. */
  const content = (i: number): boolean => i >= 0 && i < parts.length && !EMPTY_TALK.test(clauseAt(i)) && !DECIDES.test(clauseAt(i)) && foundAt(i) === null;
  /** The next clause after `i` that has words: ", and" leaves an empty one between. */
  const nextWords = (i: number): number => {
    let k = i + 2;
    while (k < parts.length && clauseAt(k) === "") k += 2;
    return k;
  };
  const roles: ChatRoles = {};
  const taken: string[] = [];
  const unknown: string[] = [];
  const unclear: string[] = [];
  const left: { before: string; clause: string; after: string }[] = [];
  let previousTaken = false;
  for (let i = 0; i < parts.length; i += 2) {
    const before = i === 0 ? "" : (parts[i - 1] as string);
    const written = parts[i] as string;
    const after = parts[i + 1] ?? "";
    const clause = clauseAt(i);
    let found = foundAt(i);
    // After "and" or "with" a clause stands for itself only when it says so: "compare haiku and sonnet reviews" names no role.
    if (found !== null && /^\s+(?:and|with)\s+$/i.test(before) && !previousTaken && !/^(?:(?:please|also) )*(?:use|let|have) /.test(clause) && !(/ (?:for|as) /.test(clause) && namedModel(found.name) !== null)) found = null;
    // "Compare outputs, review with gemini, export CSV": between two things to build, in one sentence, it may be a third. Doubt keeps it, and the plan says so.
    if (found !== null && found.loose && before === "," && /^(?:,|\s+(?:and|then)\s+)$/i.test(after) && content(i - 2) && content(nextWords(i))) {
      hidden.push(unjoin(written.trim()));
      found = null;
      previousTaken = false;
      left.push({ before, clause: written, after });
      continue;
    }
    previousTaken = found !== null || (clause === "" && previousTaken) || DECIDES.test(clause);
    if (found === null) {
      if (clause.split(" ").length <= 14 && speaksOfBoth(clause) && !/\u0000/.test(clause)) unclear.push(unjoin(written.trim()));
      // "use opsu for the reviewer": no name KStack can recognise, and the words read like a wish all the same.
      else if (/^(?:(?:please|and|also) )*use /.test(clause) && FOR.test(clause) && !NOT_A_NAME.test(FOR.exec(clause)?.[2] ?? "") && new RegExp(`(?:for|as|on) (?:the )?(?:${AGENT})\\b`).test(clause)) unclear.push(unjoin(written.trim()));
      left.push({ before, clause: written, after });
      continue;
    }
    taken.push(unjoin(written.trim().replace(/[.!?;,]+$/, "")));
    const model = namedModel(found.name);
    for (const role of found.roles) {
      const had = roles[role];
      if (model === null) unknown.push(found.name);
      else if (had !== undefined && (had.provider !== model.provider || had.model !== model.model)) unknown.push(`${had.model ?? had.provider} or ${found.name}`);
      else roles[role] = model;
    }
  }
  const out = { roles, taken, unknown: [...new Set(unknown)], unclear, kept: hidden };
  if (taken.length === 0) return { ...out, rest: text };
  let rest = "";
  for (const k of left) {
    if (k.clause.trim() === "") continue;
    // The end of a sentence stays with it, also when what followed is taken out.
    const joint = /[.!?]$/.test(rest) && /^[.!?]+$/.test(k.before) ? " " : k.before;
    rest += `${rest === "" ? "" : joint}${k.clause}${/^[.!?]+$/.test(k.after) ? k.after : ""}`;
  }
  // What joined the clauses that are gone, at the end.
  rest = rest.replace(/(?:[,;:]|\s+(?:and|but|then|also|with))\s*$/i, "").trim();
  return { ...out, rest: restore(rest) };
}
