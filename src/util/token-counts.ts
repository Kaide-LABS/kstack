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
const KEY_KIND_BEFORE = /(?<![A-Za-z])(?:api|access|refresh|session|auth|oauth|bearer|secret|security|personal|deploy|bot|csrf|xsrf|login|user|admin|service|github|gitlab|slack|npm|jwt|id|private|signing|device|push|reset|invite|root|master)[ _-]+$/i;
const COUNTED_ALONE = /^(?:estimated|measured|counted|reported|unknown|unlimited|unmeasured|none)[.,;)]*$/i;
/** The words a sentence about counting begins with. Any other word after `tokens:` could be a secret made of letters. */
const COUNTING_WORD =
  /^(?:counts|counted|counting|summed|cached|estimated|measured|reported|transcripts?|numbers?|prompts?|outputs?|inputs|characters|messages|requests|averages?|totals?|billed|charged|limited|unlimited|maximum|minimum|roughly|approximately)[,;.]?$/i;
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

/** `transcript lines summed`: the value begins a sentence about counting. `after`: the text behind it. */
const beginsSentence = (value: string, after: string): boolean => COUNTING_WORD.test(value) && /^[ \t]+[a-z]+[ \t]+[a-z]+(?!\w)/.test(after);

/** Whether the name says what kind of key it is (`access_token`, `botTokens`, `X-Session-Token`): what it is given may be a password made of any words. */
function namesAKey(name: string, before: string): boolean {
  const spaced = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return KEY_KIND_BEFORE.test(before + spaced.slice(0, Math.max(0, spaced.toLowerCase().lastIndexOf("token"))).replaceAll(".", "_"));
}

/** Whether `value`, given to the token name `name`, is a field, a sum of fields or a sentence, and so no key. `quoted`: the value stands in quotes, so it is a text and not the name of a variable. */
export function isTokenTalk(name: string, before: string, value: string, after: string, quoted = false): boolean {
  if (namesAKey(name, before)) return false;
  const counts = countsTokens(name, before);
  // `token = inputOutput`, `token: "nextToken"` and `tokens: "new model result"` may be passwords made of words; `token = nextToken` and `tokens: contextWindow` name a field.
  if (onlyFieldsAndNumbers(value)) return counts ? /token/i.test(value) || !/\s/.test(value) : !quoted && /token/i.test(value);
  return counts && (COUNTED_ALONE.test(value) || beginsSentence(value, after));
}

/** `design tokens: colors, spacing`: the named values of a design (colours, sizes). Only words, or a colour (`#ff8800`): anything with another digit in it stays hidden. */
export function isDesignTalk(before: string, name: string, value: string): boolean {
  return /^tokens?$/i.test(name) && /(?<![A-Za-z])(?:design|theme|css|style|colou?r|spacing|typography)[ -]$/i.test(before) && /^(?:[a-z]+(?:[-/,][a-z]+)*|#[0-9a-f]{3,8})[,;.]?$/i.test(value);
}

/** `tokens[i]`, `args[0]`, `config["`: an item of a list or a map with a name of its own. `after`: the text behind it, for `tokens[i + 1]` and `config["password"]`. */
export function isListItem(value: string, after: string): boolean {
  const m = /^(?:this\.)?[A-Za-z_$]*(?:s|v|list|map|config|options|store|data)\[([A-Za-z_$.]{0,40}|\d{1,4})(\][!;,)]*)?$/i.exec(value);
  if (m === null) return false;
  return m[2] !== undefined ? m[1] !== "" : m[1] === "" ? /^["'][^"'\n]{1,60}["']\]/.test(after) : /^[ \t]*[-+*%][ \t]*[A-Za-z0-9_$.]{1,40}\]/.test(after);
}

/** `password: required`: what is said about a password, not one. */
export function isStatusWord(value: string): boolean {
  return STATUS_WORD.test(value);
}

/** `the token is base64-encoded`: how it is written, not what it is. */
export function isEncodingWord(value: string): boolean {
  return /^(?:base64(?:url)?|utf-?8|sha-?(?:1|256|512)|md5|hs256|rs256|aes-?(?:128|256))-(?:encoded|hashed|signed|encrypted|based)[.,;)]*$/i.test(value);
}

/** A word for a password or key, anywhere near: `passw` is also in other languages, `key` is one only as a word of its own (`apiKey`, not `monkey`). */
const CREDENTIAL_NEAR = /passw|pass[ _-]?(?:phrase|code)|pwd|secret|credential|bearer|(?<![A-Za-z])(?:pass|pw|pin|login|auth|key)s?(?![a-z])|[a-z]Keys?(?![a-z])|(?<![\w-])(?:-u|--user)[ =]/;
const near = (text: string): boolean =>
  CREDENTIAL_NEAR.test(text) || CREDENTIAL_NEAR.test(text.toLowerCase()) || (text.match(/[A-Za-z0-9_]*token[A-Za-z0-9_]*/gi) ?? []).some((name) => /^tokens$/i.test(name) || !countsTokens(name, ""));

/**
 * A camelCase name of 32 to 39 characters with at most one number in it. Random letters of that length have more numbers, more capitals or shorter runs.
 * A password made of words looks the same (`fourPlainWordsAndANumber7`), so beside a word for a password or key (`before`, `after`: the text around it) it is not taken for a name.
 */
export function isLongFieldName(tok: string, before: string, after: string): boolean {
  if (isFieldName(tok)) return true;
  if (!/^[a-zA-Z]+(?:\d{1,2}[a-zA-Z]*)?$/.test(tok)) return false;
  const words = tok.match(/[A-Z]?[a-z]+|\d+/g) ?? [];
  const letters = words.filter((w) => !/\d/.test(w));
  const isName = words.join("").length === tok.length && letters.length >= 4 && letters.length <= tok.length / 4 && letters.every((w) => w.length <= 14 && /[aeiouy]/i.test(w) && !/[^aeiouy]{5}/i.test(w));
  return isName && !near(before) && !near(after);
}
