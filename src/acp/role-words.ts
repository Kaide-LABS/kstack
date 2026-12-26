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
  /** A clause that speaks of a model and a job but cannot be read: it stays in `rest`. */
  readonly unclear: readonly string[];
}

const AGENTS: Readonly<Record<string, ChatRole>> = { builder: "builder", builders: "builder", implementer: "builder", coder: "builder", reviewer: "reviewer", planner: "planner", researcher: "researcher", "cross-checker": "crossChecker", crosschecker: "crossChecker", "cross checker": "crossChecker" };
const ACTIVITIES: Readonly<Record<string, ChatRole>> = {
  build: "builder", builds: "builder", building: "builder", coding: "builder", code: "builder", codes: "builder", implementation: "builder",
  review: "reviewer", reviews: "reviewer", reviewing: "reviewer",
  plan: "planner", plans: "planner", planning: "planner",
  research: "researcher", researches: "researcher", researching: "researcher",
};
const alternatives = (o: Readonly<Record<string, ChatRole>>): string => Object.keys(o).sort((a, b) => b.length - a.length).join("|");
const AGENT = alternatives(AGENTS);
const ROLE = `${AGENT}|${alternatives(ACTIVITIES)}`;
const NAME = "([a-z0-9][\\w./-]*(?: [\\w./-]+){0,3}?)";
const LEAD = "(?:(?:please|ok|okay|yes|and|also|then|but|now|this time|for this (?:one|run)|i want|i d like|i'd like) )*";
const TAIL = "(?: (?:please|too|instead|as well|this time|for this (?:one|run)|for this))*";

/** `use haiku for the builder`, `opus for planning`, `sonnet as reviewer`. */
const FOR = new RegExp(`^${LEAD}(use |let |have |give me |put )?${NAME} (?:for|as|on) (?:(?:the|my|all the) )?(${ROLE})(?: (?:role|job|part|step|stage))?${TAIL}$`);
/** `sonnet 5.5 reviews`, `haiku should do the building`, `let opus plan`. */
const DOES = new RegExp(`^${LEAD}(let |have )?${NAME} (?:(?:should|will|can|must|to) )?(?:(?:do|does) (?:the )?)?(builds|build|building|reviews|review|reviewing|plans|plan|planning|researches|research|codes|code|coding)(?: it)?${TAIL}$`);
/** `builder: haiku`, `the reviewer should be opus`. */
const IS = new RegExp(`^${LEAD}(?:the )?(${AGENT}) ?(?:is|=|:|should be|will be) ?${NAME}${TAIL}$`);
/** `review with opus`, `build it using haiku`. */
const WITH = new RegExp(`^${LEAD}(build|review|plan|research)(?: it)? (?:with|using|by) ${NAME}${TAIL}$`);
/** Words that stand where a name would, in ordinary sentences: "use it for the build". */
const NOT_A_NAME = /^(?:a|an|the|it|them|this|that|these|those|my|our|your|one|some|any|each|no|not|i|we|you)\b/;

interface Found {
  readonly role: ChatRole;
  readonly name: string;
}

function readClause(clause: string): Found | null {
  const forForm = FOR.exec(clause);
  const does = forForm === null ? DOES.exec(clause) : null;
  const is = forForm === null && does === null ? IS.exec(clause) : null;
  const withForm = forForm === null && does === null && is === null ? WITH.exec(clause) : null;
  const [role, name] = forForm !== null ? [forForm[3], forForm[2]] : does !== null ? [does[3], does[2]] : is !== null ? [is[1], is[2]] : withForm !== null ? [withForm[1], withForm[2]] : [undefined, undefined];
  if (role === undefined || name === undefined) return null;
  const agent = AGENTS[role];
  // A whole remark ("maybe haiku is good") is not a name: the clause is then one that cannot be read.
  if (namedModel(name) === null && (name.split(" ").length > 3 || /(?:^| )(?:is|are|not|no|don't|maybe|good)(?: |$)/.test(name))) return null;
  // An unknown name is a wish only where a job is named as a job ("for the reviewer"), or where the words are clearly meant as a model's.
  if (namedModel(name) === null && !soundsLikeModel(name) && (agent === undefined || NOT_A_NAME.test(name) || name.split(" ").length > 2)) return null;
  return { role: agent ?? (ACTIVITIES[role] as ChatRole), name };
}

const normalise = (s: string): string => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim().replace(/[.!?;,:\s]+$/, "");

/** Where one clause ends and the next begins. A dot inside "5.5" ends nothing. */
const BREAK = /([.!?;:]+(?=\s|$)|,(?=\s|$)|\n|\s+(?:and|but|then|also)\s+|(?<!\b(?:build|review|plan|research)(?: it)?)\s+with\s+)/i;

/** A clause that is only a go-ahead or an approval: what follows its "and" stands for itself too. */
const DECIDES = /^(?:(?:ok|okay|yes) )?(?:go|go ahead|start|approve)$/;

/** Quoted words and code are the text of somebody or something else, or part of what is built. */
const QUOTED = /```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]*`|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|^[ \t]*>.*$/gm;

export function readRoleWords(text: string): RoleWords {
  const quoted: string[] = [];
  const masked = text.replace(QUOTED, (q) => `\u0000${String(quoted.push(q) - 1)}\u0000`);
  const restore = (s: string): string => s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => quoted[Number(i)] as string);
  // `builder: haiku` is one clause, though a colon usually ends one.
  const parts = masked.replace(new RegExp(`\\b(${AGENT})\\s*:\\s*`, "gi"), "$1 = ").split(BREAK);
  const roles: ChatRoles = {};
  const taken: string[] = [];
  const unknown: string[] = [];
  const unclear: string[] = [];
  const kept: { before: string; clause: string; after: string }[] = [];
  let previousTaken = false;
  for (let i = 0; i < parts.length; i += 2) {
    const before = i === 0 ? "" : (parts[i - 1] as string);
    const written = parts[i] as string;
    const clause = normalise(written);
    let found = clause === "" || /\u0000/.test(clause) ? null : readClause(clause);
    // After "and" or "with" a clause stands for itself only when it says so: "compare haiku and sonnet reviews" names no role.
    if (found !== null && /^\s+(?:and|with)\s+$/i.test(before) && !previousTaken && !/^(?:(?:please|also) )*(?:use|let|have) /.test(clause) && !(/ (?:for|as) /.test(clause) && namedModel(found.name) !== null)) found = null;
    previousTaken = found !== null || (clause === "" && previousTaken) || DECIDES.test(clause);
    if (found === null) {
      const words = clause.split(" ");
      if (words.length <= 14 && words.some((w) => soundsLikeModel(w) && namedModel(w) !== null) && new RegExp(`\\b(?:${ROLE})\\b`).test(clause) && !/\u0000/.test(clause)) unclear.push(written.trim());
      kept.push({ before, clause: written, after: parts[i + 1] ?? "" });
      continue;
    }
    taken.push(written.trim().replace(/[.!?;,]+$/, ""));
    const model = namedModel(found.name);
    const had = roles[found.role];
    if (model === null) unknown.push(found.name);
    else if (had !== undefined && (had.provider !== model.provider || had.model !== model.model)) unknown.push(`${had.model ?? had.provider} or ${found.name}`);
    else roles[found.role] = model;
  }
  if (taken.length === 0) return { roles, rest: text, taken, unknown, unclear };
  let rest = "";
  for (const k of kept) {
    if (k.clause.trim() === "") continue;
    // The end of a sentence stays with it, also when what followed is taken out.
    const joint = /[.!?]$/.test(rest) && /^[.!?]+$/.test(k.before) ? " " : k.before;
    rest += `${rest === "" ? "" : joint}${k.clause}${/^[.!?]+$/.test(k.after) ? k.after : ""}`;
  }
  // What joined the clauses that are gone, at the end.
  rest = rest.replace(/(?:[,;:]|\s+(?:and|but|then|also|with))\s*$/i, "").trim();
  return { roles, rest: restore(rest), taken, unknown, unclear };
}
