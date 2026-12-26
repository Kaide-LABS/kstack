// Tells counts of tokens, names of fields and ordinary sentences from secrets, for the log redactor (redact.ts). The word "token" means two things: a key,
// and what an AI counts. The first real build held only the second kind, and KStack hid it and warned of passwords (docs/osa/FIRST_BUILD_NOTES.md).
//
// Everything here says "harmless" only on positive evidence; whatever it does not know stays hidden. A name that holds a secret word (`password`, `secret`,
// `api_key`, `auth_token`) never gets here, except for the few words of {@link isStatusWord}.

/** The words that names of token counts and the fields around them are made of (Claude Code, Codex, and code that adds them up). */
const FIELD_WORDS = new Set(
  ("token tokens input output cache cached caching creation read write written total max maximum min minimum num number count counts prompt completion thinking reasoning used usage left " +
    "remaining budget limit context window ephemeral estimated sum all per message messages turn request requests response web search fetch server tool use cost usd model fresh new next previous prev " +
    "current last first refresh access final result data delta size length average avg service tier").split(" "),
);
/** What may stand before `tokens` in the name of a count. `access`, `session`, `api` and other kinds of keys are not here. */
const COUNT_WORDS = new Set("input output cache cached caching creation read write written total max maximum min minimum num prompt completion thinking reasoning used usage remaining budget context ephemeral estimated sum fresh new message messages".split(" "));
const KEY_KIND_BEFORE = /\b(?:api|access|refresh|session|auth|oauth|bearer|secret|security|personal|deploy|bot|csrf|xsrf|login|user|admin|service|github|gitlab|slack|npm|jwt|id|private|signing|device|push|reset|invite|root|master)[ _-]+$/i;
const COUNTED_ALONE = /^(?:estimated|measured|counted|reported|unknown|unlimited|unmeasured|none)[.,;)]*$/i;
/** A sentence after `tokens:` is let through only when the words around it are about counting. */
const ABOUT_COUNTING = /\b(?:mis)?count|summed|\bsum\b|usage|cached?\b|input|output|\bnumber\b|total|\blines?\b|\bwords?\b|transcript|prompt|estimate|measure/i;
const STATUS_WORD = /^(?:required|hashed|encrypted|redacted)[.,;)]*$/i;

/** The words of a name (`cacheRead_input1h` is cache, read, input, 1, h), lower case; null for what is not a name. */
function wordsOf(name: string): string[] | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return null;
  return (name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g) ?? []).map((w) => w.toLowerCase());
}

/** Whether `name` is the name of a field about tokens: every word of it is one such names are made of. `1h` and `5m` are how long a cache lives. */
export function isFieldName(name: string): boolean {
  const words = wordsOf(name.replace(/(^|_|[a-z])(?:1h|5m)(?=_|[A-Z]|$)/, "$1"));
  return words !== null && words.length > 0 && words.every((w) => FIELD_WORDS.has(w));
}

/** Whether `name` (all of it, `max_tokens`) counts tokens, with `before` the text in front of it. `token` alone, or after any other word, does not. */
function countsTokens(name: string, before: string): boolean {
  const words = wordsOf(name.replace(/^.*\./, ""));
  if (words === null || KEY_KIND_BEFORE.test(before)) return false;
  const at = words.indexOf("tokens");
  if (at === -1) return words[0] === "token" && words[1] === "count" && words.length === 2;
  return words.slice(0, at).every((w) => COUNT_WORDS.has(w)) && words.slice(at + 1).every((w) => COUNT_WORDS.has(w));
}

const NUMBER = /^\d{1,15}(?:\.\d{1,15})?$/;
/** Fields and numbers with signs between them (`usage.input_tokens`, `0,cacheReadInputTokens:12`). Longer ones are not looked at. */
function onlyFieldsAndNumbers(value: string): boolean {
  if (value.length > 2_000) return false;
  const pieces = value.split(/[\s,;:=+*/(){}[\]"'\\.|]+/).filter((p) => p !== "" && p !== "-");
  // A number alone is not evidence here: redact.ts has its own rule for a count.
  return pieces.some((p) => isFieldName(p)) && pieces.every((p) => NUMBER.test(p) || isFieldName(p));
}

/** Which letters follow which in ordinary English words. Seven or more random letters hold a pair that is not here. */
const FOLLOWS: Readonly<Record<string, string>> = {
  a: "bcdfgiklmnprstuvwy", b: "aeilorsuy", c: "acehiklorstuy", d: "adeginorsuvy", e: "acdefgilmnpqrstvwxy", f: "aefilortuy", g: "aeghilnorsuy", h: "aeiortuy", i: "abcdefglmnoprstvz",
  j: "aeou", k: "eilnsy", l: "adefiklmopstuvy", m: "abeimnopsuy", n: "acdefgiklnostuvy", o: "abcdefgiklmnoprstuvwy", p: "aehiloprstuy", q: "u", r: "acdegiklmnoprstuvy", s: "aceehiklmnopstuwy",
  t: "aehilorstuwy", u: "abcdegilmnprst", v: "aeioy", w: "aehinorsl", x: "aceipt", y: "eilmopst", z: "aeiz",
};
/** A word people write: lower case letters (one capital first), with a vowel, whose neighbours are found in English. */
function isPlainWord(w: string): boolean {
  const low = w.toLowerCase();
  return /^[A-Za-z]?[a-z]{1,13}$/.test(w) && /[aeiouy]/.test(low) && !/[^aeiouy]{5}|[aeiou]{4}/.test(low) && [...low].every((c, i) => i === 0 || (FOLLOWS[low[i - 1] as string] ?? "").includes(c));
}

/** `transcript lines summed`: the value begins a sentence of plain words. `after`: the text behind it. */
function beginsSentence(value: string, after: string): boolean {
  const next = /^[ \t]+([a-z]+)[ \t]+([a-z]+)(?![\w])/.exec(after);
  return next !== null && isPlainWord(value.replace(/[,;.]$/, "")) && isPlainWord(next[1] as string) && isPlainWord(next[2] as string);
}

/** Whether `value`, given to the token name `name`, is a field, a sum of fields or a sentence, and so no key. */
export function isTokenTalk(name: string, before: string, value: string, after: string): boolean {
  if (onlyFieldsAndNumbers(value)) return true;
  return countsTokens(name, before) && (COUNTED_ALONE.test(value) || (beginsSentence(value, after) && ABOUT_COUNTING.test(`${before.slice(-40)}${name} ${value}${after}`)));
}

/** `password: required`: what is said about a password, not one. */
export function isStatusWord(value: string): boolean {
  return STATUS_WORD.test(value);
}

/** `the token is base64-encoded`: how it is written, not what it is. */
export function isEncodingWord(value: string): boolean {
  return /^(?:base64(?:url)?|utf-?8|sha-?(?:1|256|512)|md5|hs256|rs256|aes-?(?:128|256))-(?:encoded|hashed|signed|encrypted|based)[.,;)]*$/i.test(value);
}

/** A camelCase name of 32 to 39 characters with at most one number in it. Random letters of that length have more numbers, more capitals or shorter runs. */
export function isLongFieldName(tok: string): boolean {
  if (isFieldName(tok)) return true;
  if (!/^[a-zA-Z]+(?:\d{1,2}[a-zA-Z]+)?$/.test(tok)) return false;
  const words = tok.match(/[A-Z]?[a-z]+|\d+/g) ?? [];
  const letters = words.filter((w) => !/\d/.test(w));
  return words.join("").length === tok.length && letters.length >= 4 && letters.length <= tok.length / 4 && letters.every((w) => w.length <= 14 && /[aeiouy]/i.test(w) && !/[^aeiouy]{5}/i.test(w));
}
