// THE redacting scrubber: one function (`redactSecrets`) for global memory (docs/osa/memory-phase1/CONTEXT.md) and for everything Harnessify writes
// to a log, a record or the terminal (`redactText`, `redactJson`, below; docs/osa/DEFAULT_CHANGES.md "Secrets are redacted before logs are written").
// Located in `util/` so that no entry point reaches `src/memory/global/` statically; `src/memory/global/redact.ts` re-exports it. The existing `src/memory/secrets.ts`
// REJECTS a secret-shaped fact; global memory instead REDACTS the secret-shaped spans before anything reaches disk, and
// reports that it did so, so the clean remainder of a sentence can still be stored. The rule list is the same one
// `findSecret` uses: this file builds span-finding (global) regexes that mirror those rules, then uses `findSecret`
// itself as the final guarantee -- a caller treats any text on which `findSecret` STILL fires after redaction as
// unredactable and refuses it, so nothing secret-shaped can reach the database or the FTS index regardless of a gap in
// span coverage. `findSecret`'s own behaviour is not changed.

import { AUTH_HEADER_SOURCE, CLOUD_KEY_SOURCE, CREDENTIAL_NAME_SOURCE, VENDOR_TOKEN_SOURCE, WEBHOOK_URL_SOURCE, entropy, findSecret } from "../memory/secrets.ts";
import { shapeSpans } from "./secret-shapes.ts";
import { isDesignTalk, isEncodingWord, isListItem, isLongFieldName, isStatusWord, isTokenTalk } from "./token-counts.ts";

/** A span `[start, end)` of `text` that was redacted, and why. */
interface Span {
  readonly start: number;
  readonly end: number;
  readonly reason: string;
}

/** The result of {@link redactSecrets}. */
export interface RedactionResult {
  readonly text: string;
  /** One reason per redacted span, in document order (e.g. `["a GitHub token", "a bearer token"]`). */
  readonly redactions: string[];
  /** Fraction of the original text (0..1) covered by redactions. A husk (> 0.5) should be refused, not stored. */
  readonly fraction: number;
}

const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
const CRED_WORD = "(?:api[ _-]?key|secret|token|password|passwd|credential|bearer|licen[cs]e|private[ _-]?key|key)";

/** Longest `_name-part` that may follow a credential word before the `=` (`DB_PASSWORD_FOR_STAGING=`): it keeps the work per start position constant, so a long run of `token_token_...` stays linear. */
const NAME_SUFFIX_MAX = 80;

/** The start of an assignment: a credential name, with what may follow it before the `=`. */
const ASSIGNED_NAME = String.raw`${CREDENTIAL_NAME_SOURCE}s?(?:[_-][A-Za-z0-9_-]{0,${String(NAME_SUFFIX_MAX)}})?`;
const ASSIGNED_VALUE = String.raw`(?:"[^"\n]*"|'[^'\n]*'|["']?[^\s"']{6,})`;

// Ordered span-finding rules mirroring the detection rules in src/memory/secrets.ts. Specific keys come before generic
// ones so the most precise reason wins when spans overlap. Every regex carries the global flag.
const PATTERNS: readonly { readonly reason: string; readonly re: RegExp; readonly logRe?: RegExp; readonly logOnly?: boolean; readonly logAccept?: (match: string, text: string, start: number) => boolean }[] = [
  { reason: "a private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  // A key pasted by hand is often wrapped: one optional break (a newline or a space) followed by a long tail is part of the key.
  { reason: "an Anthropic key", re: /\bsk-ant-[A-Za-z0-9_-]{10,}(?:\s{1,2}[A-Za-z0-9_-]{8,})?/g },
  { reason: "an API key (sk-/pk-/rk- style)", re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}(?:\s{1,2}[A-Za-z0-9_-]{8,})?/g },
  { reason: "an API key (sk-/pk-/rk- style, wrapped)", re: /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{6,15}\s{1,2}[A-Za-z0-9_-]{8,}/g },
  { reason: "a vendor token", re: new RegExp(VENDOR_TOKEN_SOURCE, "g") },
  { reason: "a Stripe-style key", re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g },
  { reason: "a GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { reason: "a Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { reason: "an AWS access key id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { reason: "a Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { reason: "a JSON web token", re: /\bey[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/g },
  { reason: "a Discord bot token", re: /\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g },
  { reason: "a bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/gi },
  // Prose such as "Basic internationalization" fits the shape; a real Basic credential is base64, so it has a digit, a capital or a base64 symbol.
  { reason: "an HTTP Basic credential", re: /\bBasic\s+[A-Za-z0-9+/]{16,}={0,2}/g, logAccept: (m) => /[\dA-Z+/=]/.test(m.replace(/^Basic\s+/, "")) },
  { reason: "an Authorization header", re: new RegExp(AUTH_HEADER_SOURCE, "gi") },
  { reason: "a webhook URL", re: new RegExp(WEBHOOK_URL_SOURCE, "g") },
  { reason: "a cloud account key", re: new RegExp(CLOUD_KEY_SOURCE, "gi") },
  { reason: "a credential assignment", re: new RegExp(String.raw`${ASSIGNED_NAME}["']?\s*[:=]\s*${ASSIGNED_VALUE}`, "gi"), logAccept: plausibleAssignment },
  // Also in JSON that is quoted inside JSON, as an AI tool's reply holds it: `\"api_key\":\"...\"`. A rule of its own beside the one above: a quote that is never closed
  // (a line that was cut off) makes this one run on over the next name, and only the other then still finds that name's value.
  {
    reason: "a credential assignment",
    re: new RegExp(String.raw`${ASSIGNED_NAME}(?:\\*["'])?\s*[:=]\s*(?:\\+"(?:[^"\\\n]|\\+[^"\\\n])*|${ASSIGNED_VALUE})`, "gi"),
    logOnly: true,
    logAccept: plausibleAssignment,
  },
  // `mysql --password hunter2x`, `docker login --token abc123def`: a long option followed by its value, with a space instead of `=`. Log profile only (global memory keeps its rule set): the value must not be a placeholder or a plain lowercase word.
  { reason: "a credential passed as an option", re: /(?<![\w-])--(?:password|passwd|pass|pwd|token|secret|api[_-]?key|auth[_-]?token|access[_-]?key|client[_-]?secret)[ \t]+(?:"[^"\n]*"|'[^'\n]*'|[^\s"'-][^\s"']{5,})/gi, logOnly: true, logAccept: plausibleOptionValue },
  { reason: "a credential stated in a sentence", re: /\b(?:password|passcode|passphrase|passwd|secret|api[ _-]?key|token|credentials?)\s+(?:is|was|are|=|:)\s+["']?[^\s"']*\d[^\s"']{5,}/gi, logAccept: plausibleStatedValue },
  // The scheme starts only at the start of a run of scheme characters (a lookbehind, not `\b`): with `\b`, every word of `a.a.a.a...` or `a-a-a-...` was a start that scanned to
  // the end of the run, which is quadratic. A password may itself hold an `@` (`user:p@ss@host`): the match runs to the LAST `@` before a space or slash, so no part of it is left behind.
  { reason: "a connection string with embedded credentials", re: /(?<![a-z0-9+.-])[0-9+.-]*[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/]+@/gi },
  // A UUID next to a credential word is a UUID-shaped secret (Heroku API keys, Azure client secrets). A bare UUID (a run
  // id) is never redacted -- the entropy rule below exempts it, matching findSecret's own `<uuid>` exemption.
  // Log profile (`logRe`): the credential word must be a whole word ("Tokens: 12" on the line after a run id, "keyed", "monkey" are not one), must sit on the same line as the
  // UUID, and after a UUID it must be introduced by punctuation or "is/as/was" ("run <uuid> key results" is prose about a run id, not a key).
  {
    reason: "a UUID-shaped secret",
    re: new RegExp(`${CRED_WORD}s?\\W{0,24}${UUID}|${UUID}\\W{0,24}(?:is |as |was )?(?:the |a |an |my |our )?${CRED_WORD}`, "gi"),
    logRe: new RegExp(`(?<![A-Za-z0-9])${CRED_WORD}s?(?![A-Za-z0-9])[^\\w\\r\\n]{0,24}${UUID}|${UUID}(?:[ \\t]*[:=(,\\u2013-][ \\t]*(?:the |a |an |my |our )?|[ \\t]+(?:is|as|was)[ \\t]+(?:the |a |an |my |our )?)${CRED_WORD}s?(?![A-Za-z0-9])`, "gi"),
  },
];

/** Log profile: {@link plausibleSecretValue} with the text around the match. */
function plausibleAssignment(match: string, text: string, start: number): boolean {
  return plausibleSecretValue(match, text.slice(Math.max(0, start - NAME_SUFFIX_MAX), start), text.slice(start + match.length, start + match.length + 60));
}

/** Log profile: `the token is base64-encoded` and `token = cache_5m_input_tokens` state no credential. */
function plausibleStatedValue(match: string): boolean {
  const m = /^(\S[\s\S]*?)\s+(?:is|was|are|=|:)\s+["']?([^\s"']*)$/i.exec(match);
  if (m === null) return true;
  const [name, v] = [m[1] ?? "", m[2] ?? ""];
  return !isEncodingWord(v) && !(/^token$/i.test(name) && isTokenTalk(name, "", v, "", /["']/.test(match)));
}

/** Log profile: whether the value after `--password ` can be a credential: six or more characters, not a placeholder, and not a plain lowercase word. */
function plausibleOptionValue(match: string): boolean {
  const v = match.replace(/^--[\w-]*?[ \t]+/, "").replace(/^["']/, "").replace(/["']$/, "");
  if (v.length < 6 || /^[<$*{%[`]/.test(v)) return false;
  return /[\dA-Z]|[^A-Za-z0-9]/.test(v);
}

const TYPE_WORD = /^(?:string|number|boolean|bigint|symbol|any|unknown|never|void|null|undefined|object|str|int|float|bool|none|true|false)[\]>|?,;):=]*$/i;

// A measured quantity: a plain number, a decimal, a percentage, a size (`12 MB`), a duration (`30s`), a multiplier (`1.5k`), a ratio or a range of these (`4096/8192`, `1500/s`, `100-200`).
const COUNT_UNIT = "(?:%|ms|us|ns|sec|secs|s|min|mins|h|hr|hrs|d|[kmgtb]i?b|bytes?|tokens?|[kmbgt])";
const COUNT_NUMBER = String.raw`[~+-]?\d[\d_,]*(?:\.\d+)?(?:e[+-]?\d+)?(?:[ ]?${COUNT_UNIT})?`;
const COUNT_VALUE = new RegExp(String.raw`^${COUNT_NUMBER}(?:(?:/|-|\.\.)${COUNT_NUMBER}|/${COUNT_UNIT})?[,;.)\]}]*$`, "i");
/** The old, looser rule for a bare number: digits with `_`, `.` and `,` (`1_000`, `1.2.3`). Kept so nothing that was accepted before is redacted now. */
const BARE_NUMBER = /^[\d_.,]+$/;
/** A name that carries a real secret word, even when it also says `token` (`auth_token`, `secretToken`, `DB_PASSWORD_TOKEN`). `author` and `authority` are not one. Separators are ignored (`api_key` = `apiKey`). */
const SECRET_NAME = /password|passwd|pwd|secret|apikey|accesskey|privatekey|signingkey|masterkey|encryptionkey|accountkey|credential|bearer|auth(?!or(?!ization))/;
/** `token_source`, `token_type`: a label about a token count or kind, whose value is a plain lowercase word (`estimated`, `bearer`). */
const TOKEN_LABEL_NAME = /^tokens?[_-](?:source|type|kind|mode|status)$/;

/**
 * Log profile only: whether the value of a `name: value` / `name = value` match can be a credential. A token COUNT (`tokens: 4096`, `tokens: 102.2%`, `max_tokens: 1.5k`,
 * `token_ttl: 30s`), a token label (`token_source: estimated`), a code fragment
 * (`token: string`, `tokens = hits.reduce(...)`, `token: randomToken()`), a placeholder (`<token>`, `${TOKEN}`, `***`) and a value of under six characters
 * are the ordinary text a transcript is full of; a real password or key is none of those. Quoted values are judged on what is inside the quotes.
 * A number is a count ONLY after a counting word: `token` is one (unless the name also holds a secret word, as in `auth_token`); `password`, `secret`, `api_key`, `auth` and
 * `credential` never are, so `password=123456` is redacted. `before` is the text just before the match, to see a prefix such as `auth_` or `secret`; `after` is
 * the text behind it, to see that a sentence goes on. Names of fields and sentences about tokens are told apart in token-counts.ts.
 */
function plausibleSecretValue(match: string, before = "", after = ""): boolean {
  const m = /^([^:=\\]*?)(?:\\*["'])?\s*([:=])\s*([\s\S]*)$/.exec(match);
  if (m === null) return true;
  const name = (m[1] ?? "").toLowerCase();
  const sep = m[2];
  const raw = (m[3] ?? "").replace(/^\\+(?=")/, "");
  const quoted = /^["']/.test(raw);
  const v = raw.replace(/^["']/, "").replace(/["']$/, "").replace(/\\+$/, "");
  if (v.length < 6 || isStatusWord(v)) return false;
  if (/token/.test(name)) {
    const prefix = /[A-Za-z0-9_.-]*$/.exec(before)?.[0] ?? "";
    const fullName = prefix.toLowerCase() + name;
    if (!SECRET_NAME.test(fullName.replace(/[_.-]/g, ""))) {
      if (COUNT_VALUE.test(v) || BARE_NUMBER.test(v)) return false; // a token count
      if (TOKEN_LABEL_NAME.test(name) && /^[a-z][a-z_-]{0,19}$/.test(v)) return false; // `token_source: estimated`
      if (!quoted && isDesignTalk(before.slice(0, before.length - prefix.length), prefix + name, v)) return false; // `design tokens: colors, spacing`
      if (isTokenTalk(prefix + (m[1] ?? ""), before.slice(0, before.length - prefix.length), v, after, quoted)) return false; // `total_input_tokens = cache_read_input_tokens`
    }
  }
  // `for token in tokens:` then an indented line of code: a word on the NEXT line, with no digit, is the block's first word, not a token's value.
  if (/token/.test(name) && sep === ":" && /:[ \t]*\r?\n/.test(match) && /^[A-Za-z_]+(?:\[\w*\])?$/.test(v)) return false;
  if (/^[<$*{%[`]/.test(v)) return false; // a placeholder, a template, an array or object literal
  if (!quoted) {
    if (/[(<]/.test(v)) return false; // a call or a generic type
    if (isListItem(v, after)) return false; // `token = tokens[i]`
    if (/^[A-Za-z_$]+(?:\.[A-Za-z_$]+)+(?:\[|[;,)\]}]*)$/.test(v)) return false; // a property chain: process.env.PASSWORD, config.apiKey, this.token
    if (sep === ":" && TYPE_WORD.test(v)) return false;
  }
  return true;
}

// A git commit or an image digest is 40 or 64 hex characters and looks exactly like a key. It is kept ONLY when the words just before it say what
// it is; a bare hex string anywhere else is still treated as a key (a Datadog application key is 40 hex characters too).
const COMMIT_CONTEXT = /\b(?:commit|sha-?(?:1|256)?|digest|hash|revision|rev)\b\W{0,4}$/i;
const COMMIT_HASH = /\b(commit|sha-?(?:1|256)?|digest|hash|revision|rev)(\W{0,4})([0-9a-f]{40}|[0-9a-f]{64})\b/gi;

/** Replaces a commit or digest hash that follows its naming word with `<sha>`, so neither the redactor nor the final gate mistakes it for a key. Pure. */
export function maskCommitHashes(text: string): string {
  return text.replace(COMMIT_HASH, (_m, word: string, sep: string) => `${word}${sep}<sha>`);
}

/** Options of {@link redactSecrets}. */
export interface RedactOptions {
  /**
   * For logs and records, where git commit ids, image digests, slugs and file paths are everywhere: a bare 40- or 64-digit hex string, a token
   * that is a path component, and a hyphen/underscore slug of short words are NOT treated as keys by the two entropy rules. Every named rule
   * (vendor prefixes, assignments, bearer tokens, key blocks...) still applies in full. Global memory leaves this off and so keeps its stricter rule
   * (a bare 40-hex string may be a Datadog application key).
   */
  readonly keepIdentifiers?: boolean;
}

const CREDENTIAL_WORD_BEFORE = /(?:key|secret|token|passw(?:or)?d|credential|bearer)s?["']?\s*(?:[:=]|is|was)?\s*["']?$/i;

/** A token that is plainly an identifier, not a key: a git/sha256 digest, part of a file path, or a slug of short words. */
function looksLikeIdentifier(text: string, start: number, tok: string): boolean {
  // A 40- or 64-digit hex string is a git id or a digest, unless the words just before it name a key (`DD_APP_KEY=<hex>`, `the api key: <hex>`).
  if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(tok)) return !CREDENTIAL_WORD_BEFORE.test(text.slice(Math.max(0, start - 40), start));
  // A directory name inside a path (`a/<token>/b`) or a file name with an extension (`<token>.ts`). A token after a slash with nothing following
  // (`https://host/<token>`) is NOT skipped: a key in a URL path is still a key.
  const after = text[start + tok.length] ?? "";
  if (after === "/" || after === "\\" || (after === "." && /[A-Za-z0-9]/.test(text[start + tok.length + 1] ?? ""))) return true;
  if (tok.length >= 40 && isCamelCaseName(tok)) return true; // 32-39 characters is where keys are; names that long are rare
  if (isLongFieldName(tok, text.slice(Math.max(0, start - 80), start), text.slice(start + tok.length, start + tok.length + 40))) return true;
  const parts = tok.split(/[-_]/);
  return parts.length >= 4 && parts.every((p) => p.length <= 16);
}

/** A camelCase / PascalCase name made of words (`shouldReturnEmptyListWhenNoUserHasAccess2`): short digit runs, words of 3.5 characters or more on average, and no more than a quarter of the characters capitals: random base-62 text has neither. */
function isCamelCaseName(tok: string): boolean {
  const words = tok.match(/[A-Z][a-z]+|[a-z]+|[A-Z]+(?![a-z])|\d+/g);
  if (words === null || words.join("").length !== tok.length) return false;
  if (words.some((w) => /^\d/.test(w) && w.length > 3)) return false;
  return words.length <= tok.length / 3.5 && (tok.match(/[A-Z]/g)?.length ?? 0) <= tok.length / 4;
}

// File paths of every OS. A path is made of directory names, and some are random (macOS: `/var/folders/9f/4kqv7z1n5c2b0y0xk8w9m3h40000gn/T`, which joins with its neighbours
// into a 40+ character run that looks like a base64 key). Log profile only: a token inside one of these ranges is not a key. A path is recognised by its shape, never by a
// list of directories:
//  - POSIX: starts at `~` or at a `/` followed by a word of letters (`/var/`, `/Users/`, `/tmp/`), has at least one more segment, and does not follow a word character, `/`, `:`
//    (so `https://host/x` is a URL, not a path: a key in a URL path is still a key) or `.`. A first segment with a digit or `+` (`/9j/4AAQ...`) is not a directory name.
//  - Windows: a drive (`C:\` or `C:/`) or a UNC share (`\\host\`) followed by segments.
const POSIX_PATH = /(?<![\w/\\:.@+~-])(?:~|(?=\/[A-Za-z][A-Za-z._-]*\/))(?:\/[\w.@+~=,%-]+)+\/?/g;
const WINDOWS_PATH = /(?<![\w\\])(?:[A-Za-z]:[\\/]|\\\\[^\s\\/:*?"<>|]+\\)(?:[^\s\\/:*?"<>|]+[\\/])*[^\s\\/:*?"<>|]*/g;

/** The `[start, end)` ranges of `text` that are file paths of any OS (see above). */
function pathRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const re of [POSIX_PATH, WINDOWS_PATH]) for (const m of text.matchAll(re)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Collects spans for the two entropy rules (long random-looking tokens and base64-style keys), skipping bare UUIDs and named commit hashes. */
function entropySpans(text: string, keepIdentifiers: boolean): Span[] {
  const out: Span[] = [];
  const paths = keepIdentifiers ? pathRanges(text) : [];
  const inPath = (start: number, end: number): boolean => paths.some(([s, e]) => start >= s && end <= e);
  for (const m of text.matchAll(/\b[A-Za-z0-9_-]{32,}\b/g)) {
    const tok = m[0];
    if (UUID_RE.test(tok)) continue; // a bare UUID is a run id, not a secret
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(tok) && COMMIT_CONTEXT.test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
    if (keepIdentifiers && (inPath(m.index, m.index + tok.length) || looksLikeIdentifier(text, m.index, tok))) continue;
    if (/[A-Za-z]/.test(tok) && /\d/.test(tok) && entropy(tok) >= 3.6) out.push({ start: m.index, end: m.index + tok.length, reason: "a long random-looking token" });
  }
  for (const m of text.matchAll(/[A-Za-z0-9+/]{40,}={0,2}/g)) {
    const tok = m[0];
    if (/[A-Z]/.test(tok) && /[a-z]/.test(tok) && /\d/.test(tok) && entropy(tok) >= 4.0 && !/^[A-Za-z0-9]+(?:\/[A-Za-z0-9._-]+){3,}$/.test(tok)) {
      if (keepIdentifiers && (inPath(m.index, m.index + tok.length) || looksLikeIdentifier(text, m.index, tok))) continue;
      out.push({ start: m.index, end: m.index + tok.length, reason: "a long base64-style key" });
    }
  }
  return out;
}

/** Merges overlapping/adjacent spans, keeping the earliest-listed reason. Input need not be sorted. */
function merge(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && s.start <= last.end) {
      if (s.end > last.end) out[out.length - 1] = { start: last.start, end: s.end, reason: last.reason };
    } else {
      out.push(s);
    }
  }
  return out;
}

/** What {@link redactSecrets} takes out of `text`, in document order. */
function secretSpans(text: string, options: RedactOptions): Span[] {
  const keep = options.keepIdentifiers === true;
  const spans: Span[] = [];
  for (const { reason, re: fullRe, logRe, logOnly, logAccept } of PATTERNS) {
    if (logOnly === true && !keep) continue;
    const re = keep && logRe !== undefined ? logRe : fullRe;
    for (const m of text.matchAll(re)) {
      if (keep && logAccept !== undefined && !logAccept(m[0], text, m.index)) continue;
      spans.push({ start: m.index, end: m.index + m[0].length, reason });
    }
  }
  spans.push(...entropySpans(text, keep));
  if (keep) spans.push(...shapeSpans(text));
  return merge(spans);
}

/** The pieces {@link redactText} takes out of `text`, as they are written there. Never show or store them: they are for judging whether something that matters was hidden. */
export function takenOut(text: string): string[] {
  return secretSpans(text, { keepIdentifiers: true }).map((s) => text.slice(s.start, s.end));
}

/**
 * Redacts every secret-shaped span of `text`, replacing it with `[redacted:<reason>]`, and reports what it removed.
 * Pure. Bare UUIDs (run ids) are preserved; UUIDs beside a credential word are redacted. The returned `fraction` lets a
 * caller refuse a husk; and because the detection rules can out-run the span rules in rare cases, callers run
 * {@link findSecret} on the result as the final gate.
 */
export function redactSecrets(text: string, options: RedactOptions = {}): RedactionResult {
  const merged = secretSpans(text, options);
  if (merged.length === 0) return { text, redactions: [], fraction: 0 };

  const parts: string[] = [];
  const redactions: string[] = [];
  let cursor = 0;
  let covered = 0;
  for (const s of merged) {
    parts.push(text.slice(cursor, s.start), `[redacted:${s.reason}]`);
    redactions.push(s.reason);
    covered += s.end - s.start;
    cursor = s.end;
  }
  parts.push(text.slice(cursor));
  return { text: parts.join(""), redactions, fraction: text.length === 0 ? 0 : covered / text.length };
}

/** True when `text` still looks like it contains a secret after redaction -- the final, authoritative gate. */
export function stillHasSecret(text: string): boolean {
  return findSecret(maskCommitHashes(text)) !== null;
}

/** What replaces a text when redaction itself fails: the text is dropped rather than written as it was. */
const WITHHELD_ON_ERROR = "[withheld: redaction failed]";

/**
 * Redacts secret-shaped spans of `text` for a log, a record or terminal output, keeping commit ids, run ids, slugs and file paths. Same rules as
 * {@link redactSecrets}. Never throws: on an error the whole text is withheld. Use it on free text only; for structured data use {@link redactJson},
 * so a marker can never break the structure.
 */
export function redactText(text: string): string {
  if (text === "") return text;
  try {
    return redactSecrets(text, { keepIdentifiers: true }).text;
  } catch {
    return WITHHELD_ON_ERROR;
  }
}

/**
 * A copy of a JSON-shaped value with {@link redactText} applied to every string VALUE. Keys, numbers, booleans and nulls are kept, and the shape is
 * unchanged, so the result serialises to JSON that parses to the same structure. Redacting the serialised text instead could eat a quote or a bracket.
 * Values deeper than 40 levels are replaced by a marker (log data is shallow; this only guards a cycle).
 */
export function redactJson<T>(value: T): T {
  return redactNode(value, 0) as T;
}

function redactNode(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactText(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= 40) return WITHHELD_ON_ERROR;
  const toJson = (value as { toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") return redactNode((toJson as () => unknown).call(value), depth + 1); // a Date, as JSON.stringify would write it
  if (Array.isArray(value)) return value.map((v) => redactNode(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactNode(v, depth + 1);
  return out;
}
